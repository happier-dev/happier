import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import {
  AlwaysOnPlacementChoice,
  AlwaysOnWakeView,
  CloudCheckPackDetail,
  ManagedServerBillingBlock,
  resolveAlwaysOnOffer,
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
          managedServers: { active: 3, included: 3, addOnUnits: 1, unitPriceCents: 400 },
          serverMonitors: { active: 25, included: 25, addOnPackSize: 25, addOnUnits: 1, packPriceCents: 500 },
        },
      },
    },
    homeName: 'Profile name',
    locale: 'en-US',
  });
  expect(offer).toMatchObject({
    homeName: 'Fathom Cloud', status: 'active', price: { amount: '$19' }, managedServerCapacity: 4,
  });
  expect(resolveManagedServerBilling({ offer, activeManagedServers: 3 })).toEqual({ kind: 'none' });
  expect(resolveManagedServerBilling({ offer, activeManagedServers: 4 })).toMatchObject({ kind: 'extraServer', included: 3 });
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

describe('Managed-server billing block', () => {
  it('Free: requires Always-On with its price on the title line and advantages only', () => {
    const view = mount(
      <ManagedServerBillingBlock
        offer={FREE}
        activeManagedServers={0}
        locale="en"
      />,
    );
    const block = view.container.querySelector(
      '[data-testid="managed-server-billing"]',
    )!;
    expect(block.textContent).toContain('Managed servers require Always-On');
    expect(block.textContent?.match(/\$19/g)).toHaveLength(1);
    expect(
      view.container.querySelector(
        '[data-testid="managed-server-billing-facts"]',
      )?.textContent,
    ).toContain('Free · Unlimited');
    view.unmount();
  });

  it('Over cap: adds the next server with its add-on price and no pricing table', () => {
    const view = mount(
      <ManagedServerBillingBlock
        offer={ACTIVE}
        activeManagedServers={3}
        locale="en"
        extraServerPrice={{ amount: '$4', amountMinor: 400, currency: 'USD' }}
      />,
    );
    const block = view.container.querySelector(
      '[data-testid="managed-server-billing"]',
    )!;
    expect(block.textContent).toContain('Add a 4th managed server');
    expect(block.textContent).toContain('+$4');
    expect(
      view.container.querySelector(
        '[data-testid="managed-server-billing-facts"]',
      ),
    ).toBeNull();
    view.unmount();
  });

  it('draws nothing under the allowance or on a self-hosted Home', () => {
    const under = mount(
      <ManagedServerBillingBlock offer={ACTIVE} activeManagedServers={2} />,
    );
    expect(
      under.container.querySelector('[data-testid="managed-server-billing"]'),
    ).toBeNull();
    under.unmount();
    const selfHosted = mount(
      <ManagedServerBillingBlock
        offer={SELF_HOSTED}
        activeManagedServers={9}
      />,
    );
    expect(
      selfHosted.container.querySelector(
        '[data-testid="managed-server-billing"]',
      ),
    ).toBeNull();
    selfHosted.unmount();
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
