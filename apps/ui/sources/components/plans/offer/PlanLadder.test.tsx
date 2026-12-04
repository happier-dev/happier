import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';

import { buildPlanLadder } from '../planSurfaceCopy';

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

describe('PlanLadder', () => {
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
    expect(screen.getTextContent()).toContain('Free up to 3 members');
  });
});
