import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import {
  AlwaysOnPlacementChoice,
  AlwaysOnWakeView,
  CloudCheckPackDetail,
  HomeTokenInformation,
  LookedAfterByChoiceRows,
  LookedAfterByField,
  ManagedServerBillingBlock,
  resolveAlwaysOnOffer,
  resolveCloudCheckUsage,
  resolveLookedAfterByOptions,
  resolveManagedServerBilling,
  type AlwaysOnOffer,
} from '@happier-dev/plugin-ui/components';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../../surfaceFixture.testSupport.js';
import { PluginUiProvider } from '../PluginUiProvider.js';

const BASE_LIMITS = {
  sessionRetentionDays: 30,
  subagentRetentionDays: 7,
  toolOutputRetentionDays: 7,
  pinnedSessions: 3,
  artifactStorageBytes: null,
  includedManagedServers: null,
  includedServerMonitors: null,
} satisfies AccountPlanResponseV1['limits'];
const ALWAYS_ON_LIMITS = {
  ...BASE_LIMITS,
  includedManagedServers: 3,
  includedServerMonitors: 25,
};
const PLAN_DEFINITION = {
  id: 'always-on',
  name: 'Always-On',
  limits: ALWAYS_ON_LIMITS,
  prices: [{ interval: 'month' as const, amountMinor: 1900, currency: 'USD' }],
};

function planResponse(
  input: Readonly<{
    plans: readonly (typeof PLAN_DEFINITION)[];
    active: boolean;
  }>,
): AccountPlanResponseV1 {
  return {
    plan: input.active
      ? {
          id: 'always-on',
          name: 'Always-On',
          via: 'account',
          source: 'polar',
          endsAt: null,
          renews: true,
          graceEndsAt: null,
          overdue: false,
        }
      : null,
    limits: input.active ? ALWAYS_ON_LIMITS : BASE_LIMITS,
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: {
      active: false,
      since: null,
      number: null,
      recurringSince: null,
    },
    supporterRing: false,
    offers: {
      baseLimits: BASE_LIMITS,
      graceDays: 0,
      plans: [...input.plans],
      teams: null,
      supporter: null,
      portalUrl: null,
    },
  };
}

const FREE = resolveAlwaysOnOffer({
  plan: planResponse({ plans: [PLAN_DEFINITION], active: false }),
  homeName: 'Fathom Cloud',
  locale: 'en-US',
});
const ACTIVE = resolveAlwaysOnOffer({
  plan: planResponse({ plans: [PLAN_DEFINITION], active: true }),
  homeName: 'Fathom Cloud',
  locale: 'en-US',
});
const SELF_HOSTED = resolveAlwaysOnOffer({
  plan: planResponse({ plans: [], active: false }),
  homeName: 'home.fathom.dev',
  locale: 'en-US',
});

it('uses purchased capacity before asking for another monthly add-on', () => {
  const plan = planResponse({ plans: [PLAN_DEFINITION], active: true });
  const enrolledMachines = [
    { machineId: 'managed-vps', canControlPower: true },
    { machineId: 'connected-vps-1', canControlPower: false },
    { machineId: 'connected-vps-2', canControlPower: false },
  ];
  const offer = resolveAlwaysOnOffer({
    plan: {
      ...plan,
      limits: { ...plan.limits, managedServers: 4, serverMonitors: 50 },
      offers: {
        ...plan.offers!,
        alwaysOn: {
          homeKind: 'cloud',
          homeName: 'Fathom Cloud',
          alwaysOn: { status: 'active', monthlyPriceCents: 1900, currency: 'USD' },
          managedServers: { active: 3, included: 3, addOnUnits: 1, unitPriceCents: 400, enrolledMachines },
          serverMonitors: { active: 25, included: 25, addOnPackSize: 25, addOnUnits: 1, packPriceCents: 500 },
        },
      },
    },
    homeName: 'Profile name',
    locale: 'en-US',
  });
  expect(offer).toMatchObject({
    homeName: 'Fathom Cloud', status: 'active', price: { amount: '$19' }, managedServerCapacity: 4,
    enrolledMachines, activeManagedServers: 3,
  });
  expect(resolveManagedServerBilling({ offer, activeManagedServers: 3 })).toEqual({ kind: 'none' });
  expect(resolveManagedServerBilling({ offer, activeManagedServers: 4 })).toMatchObject({ kind: 'extraServer', included: 3 });
  // Cloud checks count against the plan's checks plus every pack bought: 25 of 50, room left.
  expect(offer).toMatchObject({ activeServerMonitors: 25, serverMonitorCapacity: 50, serverMonitorAddOnUnits: 1 });
  expect(resolveCloudCheckUsage(offer)).toEqual({ used: 25, capacity: 50, full: false });
});

it('cloud check usage: full at capacity, unknown off an active hosted Home', () => {
  const plan = planResponse({ plans: [PLAN_DEFINITION], active: true });
  const offer = resolveAlwaysOnOffer({ plan: { ...plan, limits: { ...plan.limits, serverMonitors: 25 }, offers: { ...plan.offers!, alwaysOn: {
    homeKind: 'cloud', homeName: 'Fathom Cloud', alwaysOn: { status: 'active', monthlyPriceCents: 1900, currency: 'USD' },
    managedServers: { active: 0, included: 3, addOnUnits: 0, unitPriceCents: 400 },
    serverMonitors: { active: 25, included: 25, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 500 } } } },
  homeName: 'x', locale: 'en-US' });
  expect(resolveCloudCheckUsage(offer)).toEqual({ used: 25, capacity: 25, full: true });
  expect(resolveCloudCheckUsage(FREE)).toBeNull();
  expect(resolveCloudCheckUsage(SELF_HOSTED)).toBeNull();
});

function mount(children: React.ReactNode) {
  const context = createSurfaceContext();
  return mountThroughReactNativeWeb(
    <PluginUiProvider context={context} hostApi={createHostApiStub(context)}>
      {children}
    </PluginUiProvider>,
  );
}

function placement(
  offer: AlwaysOnOffer,
  value: 'machine' | 'alwaysOn' = 'alwaysOn',
  detail?: React.ReactNode,
) {
  const onChange = vi.fn();
  const view = mount(
    <AlwaysOnPlacementChoice
      offer={offer}
      value={value}
      onChange={onChange}
      focus="channels"
      machineDescription="One of your machines listens while it’s online."
      alwaysOnDescription="Listens around the clock, even when every machine sleeps."
      machineDetail={<span data-testid="machine-picker">vps-ams</span>}
      {...(detail ? { alwaysOnDetail: detail } : {})}
      accessibilityLabel="Where should Telegram listen?"
      testIDPrefix="listen"
    />,
  );
  const row = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-testid="listen:${id}"]`);
  return { view, onChange, row };
}

describe('Always-On offer', () => {
  it('reads one offer from the Home plan: for sale, active, self-hosted, or not offered', () => {
    expect(FREE).toMatchObject({
      kind: 'hosted',
      status: 'available',
      homeName: 'Fathom Cloud',
      price: { amount: '$19' },
      includedManagedServers: 3,
      includedServerMonitors: 25,
    });
    expect(ACTIVE).toMatchObject({ kind: 'hosted', status: 'active' });
    expect(SELF_HOSTED).toEqual({
      kind: 'selfHosted',
      homeName: 'home.fathom.dev',
    });
    const noAlwaysOnPlan = { ...PLAN_DEFINITION, limits: BASE_LIMITS };
    expect(
      resolveAlwaysOnOffer({
        plan: planResponse({ plans: [noAlwaysOnPlan], active: false }),
        homeName: 'x',
      }),
    ).toEqual({ kind: 'unavailable' });
    expect(resolveAlwaysOnOffer({ plan: null, homeName: 'x' })).toEqual({
      kind: 'unavailable',
    });
  });
});

describe('Always-On placement choice', () => {
  it('Free: machine first and free, Always-On names the Home with its price once and lists perks when chosen', () => {
    const { view, row } = placement(FREE);
    const machine = row('machine')!;
    const alwaysOn = row('alwaysOn')!;
    expect(machine.textContent).toContain('On a machine');
    expect(machine.textContent).toContain('Free');
    expect(alwaysOn.textContent).toContain('Always-On on Fathom Cloud');
    expect(alwaysOn.getAttribute('aria-checked')).toBe('true');
    expect(view.container.textContent?.match(/\$19/g)).toHaveLength(1);
    expect(
      view.container.querySelector('[data-testid="listen-perks"]')?.textContent,
    ).toContain('3 included');
    expect(view.container.textContent).not.toContain('Happier Cloud');
    view.unmount();
  });

  it('Free: the chosen row lists the one plan-advantage list, led by the surface’s focus, never “Free · Unlimited”', () => {
    const { view } = placement(FREE);
    const perks = view.container.querySelector('[data-testid="listen-perks"]')!;
    expect(perks.textContent).not.toContain('Unlimited');
    expect(perks.textContent).toContain('25, around the clock');
    expect(perks.textContent?.indexOf('channels & triggers')).toBeLessThan(perks.textContent!.indexOf('servers looked after'));
    view.unmount();
    const phone = mount(
      <AlwaysOnPlacementChoice offer={FREE} value="alwaysOn" onChange={() => {}} focus="monitoring" compact
        machineDescription="m" alwaysOnDescription="a" accessibilityLabel="Where it runs" testIDPrefix="check" />,
    );
    const short = phone.container.querySelector('[data-testid="check-perks"]')!.textContent!;
    expect(short.startsWith('cloud checks')).toBe(true);
    expect(short).toContain('higher monthly limit');
    expect(short).not.toContain('even when your devices are off');
    phone.unmount();
  });

  it('Active: an Active tag, no price and no sales pitch', () => {
    const { view, row } = placement(ACTIVE);
    expect(row('alwaysOn')!.textContent).toContain('Active');
    expect(view.container.textContent).not.toContain('$19');
    expect(
      view.container.querySelector('[data-testid="listen-perks"]'),
    ).toBeNull();
    view.unmount();
  });

  it('Self-hosted (plans: []): Always-On on your Home, no prices anywhere, no perks list', () => {
    const { view, row } = placement(SELF_HOSTED);
    expect(row('alwaysOn')!.textContent).toContain('Always-On on your Home');
    expect(view.container.textContent).not.toMatch(/\$|Free/);
    expect(
      view.container.querySelector('[data-testid="listen-perks"]'),
    ).toBeNull();
    view.unmount();
  });

  it('opens the chosen row in place and reports a new choice', () => {
    const { view, row, onChange } = placement(FREE, 'machine');
    expect(
      view.container.querySelector('[data-testid="machine-picker"]'),
    ).not.toBeNull();
    expect(
      view.container.querySelector('[data-testid="listen-perks"]'),
    ).toBeNull();
    act(() => {
      row('alwaysOn')!.click();
    });
    expect(onChange).toHaveBeenCalledWith('alwaysOn');
    view.unmount();
  });

  it('draws nothing when the Home offers no Always-On', () => {
    const { view } = placement({ kind: 'unavailable' });
    expect(view.container.querySelector('[role="radiogroup"]')).toBeNull();
    view.unmount();
  });

  it('Over cap: the surface’s pack decision opens inside the chosen Active row', () => {
    const pack = (
      <CloudCheckPackDetail
        includedServerMonitors={25}
        pack={{
          checks: 25,
          price: { amount: '$5', amountMinor: 500, currency: 'USD' },
        }}
      />
    );
    const { view, row } = placement(ACTIVE, 'alwaysOn', pack);
    const detail = view.container.querySelector(
      '[data-testid="cloud-check-pack"]',
    )!;
    expect(row('alwaysOn')!.textContent).toContain('Active');
    expect(detail.textContent).toContain('Add 25 cloud checks');
    expect(detail.textContent).toContain('+$5');
    view.unmount();
    // The pack belongs to the Always-On row: choosing the machine closes it.
    const onMachine = placement(ACTIVE, 'machine', pack);
    expect(onMachine.view.container.querySelector('[data-testid="cloud-check-pack"]')).toBeNull();
    onMachine.view.unmount();
  });
});

/** A Home on the final plan config: Pro at $19 with 3 servers (+$4 each) and 25 checks (+25 for $5). */
function homePlan(input: Readonly<{ status: 'available' | 'active'; activeServers?: number }>): AccountPlanResponseV1 {
  const pro = { ...PLAN_DEFINITION, name: 'Pro', limits: { ...ALWAYS_ON_LIMITS, voiceMinutesPerMonth: 60,
    registeredPersistentMachinesMax: 50, concurrentInteractiveRuns: 250 } };
  const base = planResponse({ plans: [pro], active: input.status === 'active' });
  return {
    ...base,
    plan: base.plan ? { ...base.plan, name: 'Pro' } : null,
    limits: input.status === 'active' ? { ...pro.limits, managedServers: 3, serverMonitors: 25 } : base.limits,
    offers: { ...base.offers!, alwaysOn: {
      homeKind: 'cloud', homeName: 'Fathom Cloud',
      alwaysOn: { status: input.status, monthlyPriceCents: 1900, currency: 'USD' },
      managedServers: { active: input.activeServers ?? 0, included: 3, addOnUnits: 0, unitPriceCents: 400 },
      serverMonitors: { active: 0, included: 25, addOnPackSize: 25, addOnUnits: 0, packPriceCents: 500 },
    } },
  };
}
const PRO_FREE = resolveAlwaysOnOffer({ plan: homePlan({ status: 'available' }), homeName: 'Profile name', locale: 'en-US' });
const PRO_TWO_USED = resolveAlwaysOnOffer({ plan: homePlan({ status: 'active', activeServers: 1 }), homeName: 'x', locale: 'en-US' });
const PRO_FULL = resolveAlwaysOnOffer({ plan: homePlan({ status: 'active', activeServers: 3 }), homeName: 'x', locale: 'en-US' });

it('projects the verified monitor pack usage and configured price for the purchase surface', () => {
  const plan = homePlan({ status: 'active' });
  const offers = plan.offers!;
  const alwaysOn = offers.alwaysOn!;
  const offer = resolveAlwaysOnOffer({ homeName: 'Home', locale: 'en-US', plan: {
    ...plan, offers: { ...offers, alwaysOn: { ...alwaysOn,
      serverMonitors: { ...alwaysOn.serverMonitors, active: 29, addOnUnits: 1, packPriceCents: 731 },
    } },
  } });
  expect(offer).toMatchObject({ kind: 'hosted', activeServerMonitors: 29, includedServerMonitors: 25,
    serverMonitorAddOnUnits: 1, checkPack: { checks: 25, price: { amountMinor: 731 } } });
});

describe('Managed-server billing block', () => {
  it('Free: the Home needs its plan, priced once from plan config, six advantages in the quiet box, the lapse line under it', () => {
    const view = mount(<ManagedServerBillingBlock offer={PRO_FREE} locale="en" />);
    const block = view.container.querySelector('[data-testid="managed-server-billing"]')!;
    expect(block.textContent).toContain('Fathom Cloud needs Pro · Always-On');
    expect(block.textContent?.match(/\$19/g)).toHaveLength(1);
    expect(block.textContent).toContain('Looking after servers around the clock needs Always-On.');
    const facts = view.container.querySelector('[data-testid="managed-server-billing-facts"]')!.textContent;
    for (const value of ['3 included, +$4 each extra', '25, around the clock', '24/7, even when your devices are off',
      'higher monthly limit on Vercel, Railway, Cloudflare', '60 min a month', '50 machines · 250 agents at once']) expect(facts).toContain(value);
    expect(block.textContent).toContain('If Pro ends, Fathom Cloud stops looking after it. Your servers keep running.');
    expect(block.textContent?.toLowerCase()).not.toContain('unlimited');
    view.unmount();
  });

  it('Over capacity: adds the next server at the Home’s add-on price, no facts, the same lapse line', () => {
    const view = mount(<ManagedServerBillingBlock offer={PRO_FULL} locale="en" />);
    const block = view.container.querySelector('[data-testid="managed-server-billing"]')!;
    expect(block.textContent).toContain('Add a 4th managed server');
    expect(block.textContent).toContain('+$4');
    expect(block.textContent).toContain('Your 3 servers included in Always-On are in use.');
    expect(block.textContent).toContain('If Pro ends');
    expect(view.container.querySelector('[data-testid="managed-server-billing-facts"]')).toBeNull();
    view.unmount();
  });

  it('draws nothing with spare capacity or on a self-hosted Home', () => {
    const spare = mount(<ManagedServerBillingBlock offer={PRO_TWO_USED} />);
    expect(spare.container.querySelector('[data-testid="managed-server-billing"]')).toBeNull();
    spare.unmount();
    const selfHosted = mount(<ManagedServerBillingBlock offer={SELF_HOSTED} activeManagedServers={9} />);
    expect(selfHosted.container.querySelector('[data-testid="managed-server-billing"]')).toBeNull();
    selfHosted.unmount();
  });
});

describe('Looked after by', () => {
  const machines = [{ id: 'm1', name: 'maya-mbp', online: true }, { id: 'm2', name: 'omar-thinkpad', online: false }];
  const t = ((_key: string, fallback?: string, values?: Record<string, string | number>) =>
    (fallback ?? '').replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name] ?? ''))) as Parameters<typeof resolveLookedAfterByOptions>[0]['t'];
  const options = (offer: AlwaysOnOffer, canControlPower = true) =>
    resolveLookedAfterByOptions({ offer, machines, canControlPower, unit: '/mo', t });

  it('Free: machines show no price and say what they do; the Home shows its plan price', () => {
    const [mine, offline, home] = options(PRO_FREE);
    expect(mine).toMatchObject({ label: 'maya-mbp', price: null, fieldFact: null, glyph: 'laptop',
      description: 'Starts, stops and checks it while it is online' });
    expect(offline!.description).toBe('Offline · checks wait for it');
    expect(home).toMatchObject({ label: 'Fathom Cloud', price: '$19/mo with Pro', fieldFact: null, glyph: 'cloud',
      description: 'Starts, reboots and watches it around the clock, even when your devices are off' });
  });

  it('Pro: the Home shows how much of the allowance it uses, then the add-on price once full', () => {
    // The allowance is a quiet fact, not a price; the add-on is a price.
    expect(options(PRO_TWO_USED)[2]).toMatchObject({ price: null, fieldFact: 'Uses 2 of 3' });
    expect(options(PRO_FULL)[2]).toMatchObject({ price: '+$4/mo', fieldFact: null });
  });

  it('promises no start or reboot when the server cannot be powered, and a self-hosted Home has no prices', () => {
    const [mine, , home] = options(SELF_HOSTED, false);
    expect(mine).toMatchObject({ description: 'Checks it while it is online', price: null });
    expect(home).toMatchObject({ label: 'home.fathom.dev', price: null,
      description: 'Watches it around the clock and alerts you' });
  });

  it('the closed field names the caretaker with its one fact', () => {
    const view = mount(<LookedAfterByField offer={PRO_TWO_USED} machines={machines} canControlPower
      value={{ kind: 'home' }} onChange={() => undefined} />);
    expect(view.container.textContent).toContain('Looked after by');
    // The name reads alone; its fact stands quietly before the chevron.
    const trigger = view.container.querySelector<HTMLElement>('[data-testid="looked-after-by"]')!;
    expect(trigger.querySelector('[data-testid="looked-after-by.fact"]')?.textContent).toBe('Uses 2 of 3');
    expect(trigger.getAttribute('aria-label')).toBe('Looked after by: Fathom Cloud · Uses 2 of 3');
    view.unmount();
  });

  it('choice rows (lab f-f5): each caretaker with what it does, the Home’s allowance fact, and its follow-up in place', () => {
    const onChange = vi.fn();
    const draw = (value: { kind: 'home' } | { kind: 'machine'; machineId: string }) => mount(
      <LookedAfterByChoiceRows offer={PRO_TWO_USED} machines={machines.slice(0, 1)} canControlPower value={value}
        onChange={onChange} homeDetail={<span data-testid="home-follow-up">token</span>}
        accessibilityLabel="Who looks after it" testID="who" />,
    );
    const view = draw({ kind: 'machine', machineId: 'm1' });
    const row = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="who:${id}"]`)!;
    expect(row('machine:m1').textContent).toContain('Starts, stops and checks it while it is online');
    expect(row('home').textContent).toContain('Starts, reboots and watches it around the clock');
    expect(row('home').textContent).toContain('Uses 2 of 3');
    // A machine costs nothing extra and no price shows on any row: the billing block below names it once.
    expect(view.container.textContent).not.toMatch(/\$|Free/);
    expect(view.container.querySelector('[data-testid="home-follow-up"]')).toBeNull();
    act(() => { row('home').click(); });
    expect(onChange).toHaveBeenCalledWith({ kind: 'home' });
    view.unmount();
    const chosen = draw({ kind: 'home' });
    expect(chosen.container.querySelector('[data-testid="home-follow-up"]')).not.toBeNull();
    chosen.unmount();
  });

  it('a one-off machine takes no managed-server slot: the Home shows no count and no add-on, only a missing plan', () => {
    const oneOff = (offer: AlwaysOnOffer) => resolveLookedAfterByOptions({ offer, machines, canControlPower: true, unit: '/mo', t, purpose: 'oneOffMachine' })[2];
    expect(oneOff(PRO_TWO_USED)).toMatchObject({ price: null, fieldFact: null });
    expect(oneOff(PRO_FULL)).toMatchObject({ price: null, fieldFact: null });
    expect(oneOff(PRO_FREE)).toMatchObject({ price: '$19/mo with Pro' });
  });

  it('a one-off machine says who creates and wakes it; Deploy keeps its server sentences', () => {
    const [mine, offline, home] = resolveLookedAfterByOptions({ offer: PRO_FREE, unit: '/mo', t, canControlPower: true, purpose: 'oneOffMachine',
      machines: [...machines.slice(0, 1).map(machine => ({ ...machine, glyph: 'server' as const })), machines[1]!] });
    expect(mine).toMatchObject({ glyph: 'server', description: 'Creates and wakes it while maya-mbp is online' });
    expect(offline).toMatchObject({ glyph: 'laptop', description: 'Offline · creates it once omar-thinkpad is back' });
    expect(home!.description).toBe('Creates and wakes it around the clock, even when your devices are off');
    expect(options(PRO_FREE)[0]!.description).toBe('Starts, stops and checks it while it is online');
    // A self-hosted Home names itself as the one that creates and wakes it (lab o-2home).
    expect(resolveLookedAfterByOptions({ offer: SELF_HOSTED, machines, canControlPower: true, unit: '/mo', t, purpose: 'oneOffMachine' })[2])
      .toMatchObject({ label: 'home.fathom.dev', price: null, description: 'Your Home creates and wakes it, even when your devices are off' });
  });

  it('a machine reads alone, with no price, under the consumer\'s own label', () => {
    const view = mount(<LookedAfterByField label="Managed from" offer={PRO_FREE} machines={machines} canControlPower
      value={{ kind: 'machine', machineId: 'm1' }} onChange={() => undefined} />);
    expect(view.container.textContent).toContain('Managed from');
    expect(view.container.textContent).not.toContain('Looked after by');
    const trigger = view.container.querySelector<HTMLElement>('[data-testid="looked-after-by"]')!;
    expect(trigger.querySelector('[data-testid="looked-after-by.fact"]')).toBeNull();
    expect(trigger.getAttribute('aria-label')).toBe('Managed from: maya-mbp');
    view.unmount();
  });

  it('a platform deploy: machines deploy while online, the Home deploys around the clock with no price or slot', () => {
    const deploy = (offer: AlwaysOnOffer) =>
      resolveLookedAfterByOptions({ offer, machines, canControlPower: false, unit: '/mo', t, purpose: 'platformDeploy' });
    const [mine, offline, home] = deploy(PRO_FREE);
    expect(mine).toMatchObject({ label: 'maya-mbp', price: null, description: 'Deploys while it is online' });
    expect(offline!.description).toBe('Offline · deploys wait for it');
    // A hosted deploy takes no managed-server slot and no plan, so the Home is never priced or counted here.
    expect(home).toMatchObject({ label: 'Fathom Cloud', price: null, fieldFact: null, glyph: 'cloud',
      description: 'Always-On deploys around the clock, even when your devices are off' });
    expect(deploy(PRO_FULL)[2]).toMatchObject({ price: null, fieldFact: null });
    expect(deploy(SELF_HOSTED)[2]).toMatchObject({ label: 'home.fathom.dev', price: null, fieldFact: null });
  });

  it('a deploy token says what it deploys to and that the Home can read it', () => {
    const view = mount(<HomeTokenInformation offer={SELF_HOSTED} providerName="Vercel" purpose="deploy" sessionsEndToEndEncrypted />);
    const block = view.container.querySelector('[data-testid="home-token-information"]')!;
    expect(block.textContent).toContain('How home.fathom.dev protects this Vercel token');
    expect(block.textContent).toContain('deploys to Vercel, even when your devices are off');
    expect(block.textContent).toContain('home.fathom.dev can read it to deploy; it is not end-to-end encrypted');
    expect(block.textContent).toContain('stay end-to-end encrypted');
    expect(block.textContent).not.toContain('reboot');
    view.unmount();
  });

  it('a token for checks and reports says what is sent where, who reads it and how to take it back', () => {
    const view = mount(<HomeTokenInformation offer={SELF_HOSTED} purpose="automationResult" />);
    const block = view.container.querySelector('[data-testid="home-token-information"]')!;
    expect(block.textContent).toContain('How home.fathom.dev protects this token');
    expect(block.textContent).toContain('sends the checks and reports you approve to the Telegram chat you choose for each');
    expect(block.textContent).toContain('home.fathom.dev can read it to send only those messages; it is not end-to-end encrypted');
    expect(block.textContent).toContain('Settings → Secrets');
    view.unmount();
  });

  it('a one-off machine\'s token says the Home creates, wakes and stops it (lab machine-pick-1204 o-2cloud)', () => {
    const view = mount(<HomeTokenInformation offer={SELF_HOSTED} providerName="Vercel" purpose="oneOffMachine" machineName="docs-preview-box" />);
    const block = view.container.querySelector('[data-testid="home-token-information"]')!;
    expect(block.textContent).toContain('create, wake and stop docs-preview-box');
    // Nothing said the Account is end-to-end encrypted, so the block does not claim it.
    expect(block.textContent).not.toContain('stay end-to-end encrypted');
    expect(block.textContent).toContain('it is not end-to-end encrypted');
    expect(block.textContent).not.toContain('reboot');
    view.unmount();
  });

  it('token information is information only: the Home, the provider, what it is used for, no switch', () => {
    const view = mount(<HomeTokenInformation offer={PRO_TWO_USED} providerName="Hetzner" machineName="vps-1" canControlPower />);
    const block = view.container.querySelector('[data-testid="home-token-information"]')!;
    expect(block.textContent).toContain('How Fathom Cloud protects this Hetzner token');
    expect(block.textContent).toContain('start, reboot and checks for vps-1');
    // The Home reads every token it keeps: the one end-to-end exception is said for a server token too.
    expect(block.textContent).toContain('Fathom Cloud can read it to act for you; it is not end-to-end encrypted');
    expect(block.textContent).toContain('Settings → Secrets');
    expect(view.container.querySelector('[role="switch"], input[type="checkbox"]')).toBeNull();
    view.unmount();
  });
});

describe('Always-On wake view', () => {
  const machine = {
    title: 'dev-box-2 is online',
    summary: 'Woke in 41 s · the agent is reading the repo',
    elapsed: '0:41',
    facts: [{ label: 'Runs on', value: 'ops-pool' }],
  };
  it('waking: three Home steps done, the agent working, the reply still ahead', () => {
    const view = mount(
      <AlwaysOnWakeView
        homeName="Fathom Cloud"
        current="agentWorking"
        stepTimes={{
          received: '02:13:08',
          statusNoteSent: '02:13:09',
          waking: '02:13:10',
        }}
        machine={machine}
        channel={{
          title: '@fathom_ops_bot · direct message',
          agentTyping: true,
          messages: [
            {
              kind: 'incoming',
              text: 'prod checkout is 500ing, can you look?',
              meta: 'Ana · 02:13',
            },
            {
              kind: 'statusNote',
              text: 'Waking dev-box-2.',
              meta: 'Status note from Fathom Cloud',
            },
          ],
        }}
      />,
    );
    expect(
      view.container.querySelector('[data-testid="always-on-wake-home"]')
        ?.textContent,
    ).toContain('On Fathom Cloud');
    expect(
      view.container.querySelector('[data-testid="always-on-wake-machine"]')
        ?.textContent,
    ).toContain('end-to-end encrypted');
    expect(
      view.container.querySelector('[data-testid="always-on-wake-typing"]'),
    ).not.toBeNull();
    expect(view.container.textContent).toContain('02:13:10');
    view.unmount();
  });

  it('shows only the wake steps when there are no machine details or chat messages', () => {
    const view = mount(
      <AlwaysOnWakeView
        homeName="Fathom Cloud"
        current="waking"
        machine={{ title: 'dev-box-2', summary: '', facts: [] }}
        channel={{ title: 'chat', agentTyping: false, messages: [] }}
      />,
    );

    expect(view.container.querySelector('[data-testid="always-on-wake-rail"]')?.textContent)
      .toContain('Waking the machine');
    expect(view.container.textContent).not.toContain('dev-box-2');
    expect(view.container.querySelector('[data-testid="always-on-wake-chat"]')).toBeNull();
    view.unmount();
  });

  it('replied: the reply shows and nothing is still writing', () => {
    const view = mount(
      <AlwaysOnWakeView
        homeName="Fathom Cloud"
        current="replied"
        machine={machine}
        channel={{
          title: 'chat',
          agentTyping: false,
          messages: [
            {
              kind: 'reply',
              text: 'Restarted the pool; /checkout returns 200.',
              meta: 'End-to-end encrypted reply',
            },
          ],
        }}
      />,
    );
    expect(
      view.container.querySelector('[data-testid="always-on-wake-typing"]'),
    ).toBeNull();
    expect(view.container.textContent).toContain('Restarted the pool');
    view.unmount();
  });
});
