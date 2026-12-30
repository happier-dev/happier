import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { buildPlanLadder, buildPlanLadderTeam } from '../planSurfaceCopy';

const limits = (overrides: Partial<AccountLimitsV1>): AccountLimitsV1 => ({
  sessionRetentionDays: 30,
  subagentRetentionDays: 7,
  toolOutputRetentionDays: null,
  pinnedSessions: 50,
  artifactStorageBytes: null,
  ...overrides,
});

const plan = (
  id: string,
  name: string,
  amountMinor: number,
  overrides: Partial<AccountLimitsV1>,
): PlanDefinitionV1 => ({
  id,
  name,
  limits: limits(overrides),
  prices: [{ interval: 'month', amountMinor, currency: 'usd' }],
});

const ladder = (currentPlanId: string | null) =>
  buildPlanLadder({
    baseLimits: limits({
      toolOutputRetentionDays: 30,
      artifactStorageBytes: 500_000_000,
    }),
    plans: [
      plan('plus', 'Plus', 699, {
        sessionRetentionDays: 365,
        toolOutputRetentionDays: 90,
        artifactStorageBytes: 5_000_000_000,
      }),
      plan('pro', 'Pro', 1900, {
        sessionRetentionDays: 365,
        toolOutputRetentionDays: 90,
        artifactStorageBytes: 5_000_000_000,
        includedManagedServers: 3,
      }),
    ],
    currentPlanId,
  });

/** A comparison row's cells, in order. */
const rowText = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) =>
  screen.findHostByTestId(`plan-ladder-compare-${id}`)!
    .findAll((node) => String(node.type) === 'Text')
    .map((node) => [node.props.children].flat(Infinity).filter((child) => typeof child === 'string').join(''))
    .join(' | ');

describe('PlanLadder', () => {
  it('marks a full plan Beta full with no purchase, and keeps the current plan and moving down (U3)', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const columns = ladder('plus').map((column) => (column.id === 'pro' || column.id === 'plus' ? { ...column, full: true } : column));
    const screen = await renderScreen(
      <PlanLadder
        showSupporter
        columns={columns}
        team={null}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={() => {}}
        onSetUpTeam={null}
      />,
    );
    expect(screen.findAllByTestId('plan-ladder-cta-pro')).toHaveLength(0);
    expect(screen.findAllByTestId('plan-ladder-full-pro').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain(t('planSurface.planFull'));
    expect(screen.findAllByTestId('plan-ladder-current-plus').length).toBeGreaterThan(0);
    expect(screen.findAllByTestId('plan-ladder-move-free').length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it('prints each plan with the same facts, and opens every limit only behind Compare all features', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
        showSupporter
        columns={ladder(null)}
        team={null}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={null}
        onSetUpTeam={null}
      />,
    );
    expect(
      screen.findHostByTestId('plan-ladder-fact-free-servers')?.props,
    ).toBeDefined();
    expect(screen.getTextContent()).toMatch(
      /30 days[\s\S]*1 year[\s\S]*1 year/,
    );
    expect(screen.getTextContent()).toMatch(
      /self-host[\s\S]*self-host[\s\S]*3/,
    );
    expect(screen.findHostByTestId('plan-ladder-compare')).toBeNull();

    await screen.pressByTestIdAsync('plan-ladder-compare-toggle');
    expect(
      screen.findHostByTestId('plan-ladder-compare-toolOutputs'),
    ).not.toBeNull();
    expect(screen.findHostByTestId('plan-ladder-compare-files')).not.toBeNull();
  });

  it('wraps a fact that outgrows its column side by side rather than clipping it (live 1440 px, owner 12-09)', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
        showSupporter
        columns={ladder(null)}
        team={null}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={null}
        onSetUpTeam={null}
      />,
    );
    const row = screen.findHostByTestId('plan-ladder-fact-free-servers')!;
    const values = row.findAll((node) => typeof node.type === 'string' && node.props.children === 'self-host');
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) expect(value.props.numberOfLines ?? null).toBeNull();
  });

  it('keys every plan with the short lowercase facts and says who each Cloud plan is for (plans-system r2)', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
        showSupporter
        columns={[
          ...ladder(null),
          ...buildPlanLadder({ baseLimits: null, plans: [plan('studio', 'Studio', 4900, {})], currentPlanId: null }),
        ]}
        team={null}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={null}
        onSetUpTeam={null}
      />,
    );
    // The long comparison titles squeezed a desktop column until its value vanished; the print keeps the short keys.
    const text = screen.getTextContent();
    expect(text).toMatch(/history[\s\S]*files[\s\S]*pins/);
    expect(text).not.toContain('Sessions');
    expect(text).not.toContain('Files and artifacts');
    for (const id of ['free', 'plus', 'pro']) {
      expect(screen.findHostByTestId(`plan-ladder-audience-${id}`)).not.toBeNull();
    }
    // A plan this app has no line for (a server's own plan) draws none rather than a guess.
    expect(screen.findHostByTestId('plan-ladder-audience-studio')).toBeNull();
  });

  it('gives the next plan up the primary, marks the current plan, and sends lower plans to billing', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const choose = vi.fn();
    const move = vi.fn();
    const screen = await renderScreen(
      <PlanLadder
        showSupporter
        columns={ladder('plus')}
        team={{
          freeSeats: 3,
          seatPrice: { interval: 'month', amountMinor: 2400, currency: 'usd' },
          full: false,
          seat: null,
        }}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={choose}
        onMovePlan={move}
        onSetUpTeam={() => {}}
      />,
    );
    expect(screen.findHostByTestId('plan-ladder-current-plus')).not.toBeNull();
    expect(screen.findHostByTestId('plan-ladder-cta-free')).toBeNull();
    await screen.pressByTestIdAsync('plan-ladder-cta-pro');
    expect(choose).toHaveBeenCalledWith('pro', 'month');
    await screen.pressByTestIdAsync('plan-ladder-move-free');
    expect(move).toHaveBeenCalledTimes(1);
  });

  it('upgrades to the next plan and offers a plan beyond it as a choice (plans-system r2)', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder showSupporter columns={ladder(null)} team={null} compact={false} purchasable busyPlanId={null}
        onChoosePlan={() => {}} onMovePlan={null} onSetUpTeam={null} />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('Upgrade to Plus');
    expect(text).toContain('Choose Pro');
    expect(text).not.toContain('Upgrade to Pro');
    await screen.unmount();
  });

  it('compares every plan on a phone too, each limit naming itself above its values', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
        showSupporter
        columns={ladder(null)}
        team={null}
        compact
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={null}
        onSetUpTeam={null}
      />,
    );
    await screen.pressByTestIdAsync('plan-ladder-compare-toggle');
    // The person on the top plan had nothing beside their own column, and one on Free never saw Pro.
    expect(rowText(screen, 'history')).toBe('Sessions | 30 days | 1 year | 1 year');
    expect(rowText(screen, 'servers')).toBe('Managed servers | Self-host | Self-host | 3');
  });

  it('says a full paid Team is Beta full and still lets people set up Team Free (U3)', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
        showSupporter
        columns={ladder(null)}
        team={{ freeSeats: 3, seatPrice: { interval: 'month', amountMinor: 2400, currency: 'usd' }, full: true, seat: null }}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={null}
        onSetUpTeam={() => {}}
      />,
    );
    expect(screen.findAllByTestId('plan-ladder-team-full').length).toBeGreaterThan(0);
    expect(screen.getTextContent()).toContain(t('planSurface.planFull'));
    expect(screen.findAllByTestId('plan-ladder-team').length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it('bills every member of a paid Team and keeps Team Free as its own fact', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const render = (seatPrice: { interval: 'month'; amountMinor: number; currency: string } | null) => renderScreen(
      <PlanLadder
        showSupporter
        columns={ladder(null)}
        team={{ freeSeats: 3, seatPrice, full: false, seat: null }}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={() => {}}
        onSetUpTeam={() => {}}
      />,
    );
    // Paid Team bills every active member (teamSeats.ts); the free tier is a separate Team, not seats inside it.
    const paid = (await render({ interval: 'month', amountMinor: 2400, currency: 'usd' })).getTextContent();
    expect(paid).toContain('Every member is billed');
    expect(paid).toContain('Team Free');
    expect(paid).toContain('up to 3');
    expect(paid).not.toContain('3 free');
    expect(paid).not.toContain('Free up to 3 members');

    // Where no paid Team is offered, the card is Team Free alone.
    const free = (await render(null)).getTextContent();
    expect(free).toContain('Free up to 3 members');
    expect(free).not.toContain('Every member is billed');
  });

  it.each([false, true])('compares the paid Team offer without promising Pro allowances or a Supporter Pack (compact=%s)', async (compact) => {
    const { PlanLadder } = await import('./PlanLadder');
    const pro = plan('team', 'Personal · Always-On', 1900, {
      registeredPersistentMachinesMax: 50, hostedIngressEventsPerMonth: 25_000, hostedAnalyticsEventsPerMonth: 350_000,
    });
    const legacy = {
      freeSeats: 3,
      seatPrices: [{ interval: 'month' as const, amountMinor: 2400, currency: 'usd' }],
      limitsFromPlanId: 'pro',
      hostedAnalyticsEventsPerMonthPooled: 500_000,
    };
    const teams = {
      ...legacy,
      paidSeatLimits: limits({
        registeredPersistentMachinesMax: 25, hostedIngressEventsPerMonth: 10_000, hostedAnalyticsEventsPerMonth: 500_000,
      }),
    };
    const render = (teamOffer: typeof legacy) => renderScreen(
      <PlanLadder
        showSupporter
        columns={buildPlanLadder({ baseLimits: limits({}), plans: [pro], currentPlanId: null })}
        team={buildPlanLadderTeam({ teams: teamOffer })}
        compact={compact}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={null}
        onSetUpTeam={() => {}}
      />,
    );
    const screen = await render(teams);
    // The Team prints the plans' own facts from its seat, so history, pins and the rest stand on one line across.
    expect.soft(screen.findHostByTestId('plan-ladder-fact-team-history')).not.toBeNull();
    expect.soft(screen.findHostByTestId('plan-ladder-fact-team-pins')).not.toBeNull();
    await screen.pressByTestIdAsync('plan-ladder-compare-toggle');
    expect.soft(rowText(screen, 'machines')).toMatch(/\| 50 \| 25$/);
    expect.soft(rowText(screen, 'alwaysOnEvents')).toMatch(/\| 25,000\/mo \| 10,000\/mo$/);
    expect.soft(rowText(screen, 'analytics')).toMatch(/\| 350,000\/mo \| 500,000\/mo$/);
    expect.soft(rowText(screen, 'supporter')).toBe('Supporter Pack | — | Included | —');
    expect.soft(screen.getTextContent()).not.toContain('Pro limits');
    await screen.unmount();

    const older = await render(legacy);
    expect(older.findByTestId('plan-ladder-team')).toBeTruthy();
    await older.pressByTestIdAsync('plan-ladder-compare-toggle');
    expect(rowText(older, 'machines')).toMatch(/\| 50$/);
    await older.unmount();
  });
});

describe('PlanLadder with a yearly price', () => {
  const platformOS = Platform.OS;
  beforeEach(() => { Platform.OS = 'web'; });
  afterEach(() => { Platform.OS = platformOS; });

  const yearly = { interval: 'year', amountMinor: 6900, currency: 'usd' } as const;
  const withYearly = (currentPlanId: string | null) =>
    ladder(currentPlanId).map((column) => column.id === 'plus' ? { ...column, yearlyPrice: yearly } : column);
  type Ladder = typeof import('./PlanLadder').PlanLadder;
  const render = async (props: Partial<React.ComponentProps<Ladder>>) => {
    const { PlanLadder } = await import('./PlanLadder');
    return renderScreen(
      <PlanLadder showSupporter columns={withYearly(null)} team={null} compact={false} purchasable busyPlanId={null}
        onChoosePlan={() => {}} onMovePlan={() => {}} onSetUpTeam={null} {...props} />,
    );
  };
  const noteIds = ['free', 'plus', 'pro'].map((id) => `plan-ladder-billing-${id}`);

  it('adds no billing line while every plan has one price', async () => {
    const screen = await render({ columns: ladder(null) });
    for (const id of noteIds) expect(screen.findAllByTestId(id)).toHaveLength(0);
    await screen.unmount();
  });

  it('shows the month beside the year, and the yearly price as its monthly share with what is billed', async () => {
    const monthly = await render({ interval: 'month' });
    expect(monthly.getTextContent()).toContain('$6.99');
    expect(monthly.getTextContent()).toContain('or $69 a year');
    await monthly.unmount();
    const screen = await render({ interval: 'year' });
    expect(screen.getTextContent()).toContain('$5.75');
    expect(screen.getTextContent()).toContain('Billed yearly, $69');
    // Pro sells by the month only, so the yearly view still says its own price and how it bills.
    expect(screen.getTextContent()).toContain('$19');
    expect(screen.getTextContent()).toContain('Billed monthly');
    await screen.unmount();
  });

  it('keeps the annual-only current plan in the compact monthly view', async () => {
    const onMovePlan = vi.fn();
    const columns = withYearly('plus').map((column) => column.id === 'plus' ? { ...column, price: null } : column);
    const screen = await render({ columns, compact: true, interval: 'month', billing: { interval: 'year' },
      onMovePlan, onSwitchInterval: vi.fn() });
    try {
      expect(screen.getTextContent()).toContain('Billed yearly, $69');
      expect(screen.findHostByTestId('plan-ladder-current-plus')).not.toBeNull();
      expect(screen.findByTestId('plan-ladder-switch-interval')).toBeNull();
      await screen.pressByTestIdAsync('plan-ladder-move-free');
      expect(onMovePlan).toHaveBeenCalledOnce();
    } finally { await screen.unmount(); }
  });

  it('offers the other interval on the person\u2019s own plan, and the way back while a change waits', async () => {
    const onSwitchInterval = vi.fn();
    const base = { columns: withYearly('plus'), onSwitchInterval };
    const own = await render({ ...base, interval: 'month', billing: { interval: 'month' } });
    expect(own.findAllByTestId('plan-ladder-current-plus').length).toBeGreaterThan(0);
    await own.unmount();

    const other = await render({ ...base, interval: 'year', billing: { interval: 'month' } });
    await other.pressByTestIdAsync('plan-ladder-switch-interval');
    expect(onSwitchInterval).toHaveBeenLastCalledWith('year');
    await other.unmount();

    const waiting = { interval: 'year', next: { interval: 'month', date: '12 Dec 2027' } } as const;
    const starts = await render({ ...base, interval: 'month', billing: waiting });
    expect(starts.findAllByTestId('plan-ladder-switch-interval')).toHaveLength(0);
    expect(starts.getTextContent()).toContain('Starts 12 Dec 2027');
    await starts.unmount();

    const keep = await render({ ...base, interval: 'year', billing: waiting });
    await keep.pressByTestIdAsync('plan-ladder-switch-interval');
    expect(onSwitchInterval).toHaveBeenLastCalledWith('year');
    await keep.unmount();
  });
});
