import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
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
      plan('lite', 'Lite', 299, {
        sessionRetentionDays: 90,
        toolOutputRetentionDays: 60,
        artifactStorageBytes: 1_000_000_000,
      }),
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
    .findAll((node) => node.type === 'Text')
    .map((node) => [node.props.children].flat(Infinity).filter((child) => typeof child === 'string').join(''))
    .join(' | ');

describe('PlanLadder', () => {
  it('marks a full plan Beta full with no purchase, and keeps the current plan and moving down (U3)', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const columns = ladder('plus').map((column) => (column.id === 'pro' || column.id === 'plus' || column.id === 'lite' ? { ...column, full: true } : column));
    const screen = await renderScreen(
      <PlanLadder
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
    expect(screen.findAllByTestId('plan-ladder-move-lite').length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it('prints each plan with the same facts, and opens every limit only behind Compare all features', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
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
      /30 days[\s\S]*90 days[\s\S]*1 year/,
    );
    expect(screen.getTextContent()).toMatch(
      /self-host[\s\S]*self-host[\s\S]*self-host[\s\S]*3/,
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
    for (const id of ['free', 'lite', 'plus', 'pro']) {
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
        columns={ladder('plus')}
        team={{
          freeSeats: 3,
          seatPrice: { interval: 'month', amountMinor: 2400, currency: 'usd' },
          full: false,
          seat: null,
          seatPlanName: null,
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
    expect(screen.findHostByTestId('plan-ladder-cta-lite')).toBeNull();
    await screen.pressByTestIdAsync('plan-ladder-cta-pro');
    expect(choose).toHaveBeenCalledWith('pro');
    await screen.pressByTestIdAsync('plan-ladder-move-free');
    expect(move).toHaveBeenCalledTimes(1);
  });

  it('explains why the phone comparison shows the current plan and one upgrade', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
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
    expect(screen.findHostByTestId('plan-ladder-compare-heading')?.props.accessibilityRole).toBe('header');
    expect(screen.getTextContent()).toContain('Your plan and the next');
  });

  it('says a full paid Team is Beta full and still lets people set up Team Free (U3)', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const screen = await renderScreen(
      <PlanLadder
        columns={ladder(null)}
        team={{ freeSeats: 3, seatPrice: { interval: 'month', amountMinor: 2400, currency: 'usd' }, full: true, seat: null, seatPlanName: null }}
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
        columns={ladder(null)}
        team={{ freeSeats: 3, seatPrice, full: false, seat: null, seatPlanName: null }}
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

  it('compares the Team beside the plans with its seat plan limits and pooled analytics, and names what each plan leaves to you', async () => {
    const { PlanLadder } = await import('./PlanLadder');
    const pro = plan('pro', 'Pro · Always-On', 1900, { pinnedSessions: 500, includedManagedServers: 3, hostedAnalyticsEventsPerMonth: 250_000 });
    const teams = { freeSeats: 3, seatPrices: [{ interval: 'month' as const, amountMinor: 2400, currency: 'usd' }] };
    const render = (team: ReturnType<typeof buildPlanLadderTeam>) => renderScreen(
      <PlanLadder
        columns={buildPlanLadder({ baseLimits: limits({}), plans: [pro], currentPlanId: null })}
        team={team}
        compact={false}
        purchasable
        busyPlanId={null}
        onChoosePlan={() => {}}
        onMovePlan={null}
        onSetUpTeam={() => {}}
      />,
    );
    const screen = await render(buildPlanLadderTeam({ plans: [pro], teams: { ...teams, limitsFromPlanId: 'pro', hostedAnalyticsEventsPerMonthPooled: 500_000 } }));
    expect(screen.getTextContent()).toContain('Pro limits');
    await screen.pressByTestIdAsync('plan-ladder-compare-toggle');
    const row = (id: string) => rowText(screen, id);
    expect(row('servers')).toBe('Managed servers | Self-host | 3 | 3');
    expect(row('analytics')).toBe('Hosted analytics | Self-host | 250,000/mo | 500,000/mo');
    expect(row('supporter')).toBe('Supporter Pack | — | Included | Included');
    await screen.unmount();

    // A server that does not name the seat's plan still sells the Team; its limits are not guessed.
    const older = await render(buildPlanLadderTeam({ plans: [pro], teams }));
    expect(older.getTextContent()).not.toContain('Pro limits');
    await older.pressByTestIdAsync('plan-ladder-compare-toggle');
    expect(rowText(older, 'supporter')).toBe('Supporter Pack | — | Included');
    await older.unmount();
  });
});
