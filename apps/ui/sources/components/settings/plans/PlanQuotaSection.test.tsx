import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { PlanQuotaSection } from './PlanQuotaSection';

type Meter = NonNullable<AccountPlanResponseV1['quota']>['meters'][number];
const meter = (metric: Meter['metric'], used: number, baseLimit: number | null, granted = 0): Meter => {
  const limit = baseLimit === null ? null : baseLimit + granted;
  return { metric, used, baseLimit, granted, limit, remaining: limit === null ? null : Math.max(0, limit - used) };
};

function pro(quota?: AccountPlanResponseV1['quota']): AccountPlanResponseV1 {
  return {
    plan: { id: 'pro', name: 'Pro', via: 'account', source: 'polar', endsAt: null, renews: true, graceEndsAt: null, overdue: false },
    limits: {
      sessionRetentionDays: 365, subagentRetentionDays: 30, toolOutputRetentionDays: null,
      pinnedSessions: null, artifactStorageBytes: 5_000_000_000, managedServers: 3, serverMonitors: 25,
    },
    usage: { pinnedSessions: 212, artifactStorageBytes: 1_800_000_000, managedServers: 3, serverMonitors: 11 },
    ...(quota ? { quota } : {}),
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
  };
}

const text = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) => {
  const node = screen.findHostByTestId(id);
  if (!node) return null;
  const parts: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object' && 'children' in (value as object)) walk((value as { children: unknown }).children);
  };
  walk(node.children);
  return parts.join('');
};

describe('PlanQuotaSection', () => {
  afterEach(async () => { await standardCleanup(); });

  it('reads an applied reset against the plan limit, with its mark and the plan-limit tick', async () => {
    const screen = await renderScreen(<PlanQuotaSection data={pro({
      period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
      meters: [
        meter('hosted_ingress_events', 27_900, 25_000, 25_000),
        meter('analytics_events', 250_000, 250_000),
        meter('voice_seconds', 18 * 60, 60 * 60),
        meter('growth_crawl_pages', 0, 0),
      ],
    })} />);

    expect(text(screen, 'plan-quota-row-hosted_ingress_events')).toContain('27,900 of 25,000');
    expect(text(screen, 'plan-quota-row-hosted_ingress_events:sub')).toBe('Reset applied: +25,000 until Dec 31');
    expect(screen.findHostByTestId('plan-quota-row-hosted_ingress_events:bar:marker')).toBeTruthy();
    // At a monthly cap: amber with its note; a running quantity at its cap is only full.
    expect(text(screen, 'plan-quota-row-analytics_events')).toContain('At the limit');
    expect(text(screen, 'plan-quota-row-managedServers')).toContain('All in use');
    expect(text(screen, 'plan-quota-row-voice_seconds')).toContain('18 of 60 min');
    // A meter the plan neither includes nor raised is left out.
    expect(screen.findHostByTestId('plan-quota-row-growth_crawl_pages')).toBeNull();
    expect(text(screen, 'plan-quota-month')).toContain('Resets Jan 1');
  });

  it('reads the live counts against their limits, the Vault as its measured day, and the sandbox hours left', async () => {
    const data = pro({
      period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
      live: {
        connectedMachines: 2, concurrentAgents: 1, workflowRuns: 0, activeVoiceSessions: 0, extraAlwaysOnServers: 1,
        sandboxAvailableMillicredits: 12_500, backupVaultBytesEstimate: 3_400_000_000, backupVaultMeasuredDay: '2026-12-05',
      },
      meters: [meter('hosted_ingress_events', 1_200, 25_000)],
    });
    const screen = await renderScreen(<PlanQuotaSection data={{ ...data, limits: { ...data.limits,
      registeredPersistentMachinesMax: 5, concurrentInteractiveRuns: 3, automationConcurrentRuns: 2,
      voiceConcurrentSessions: 1, includedManagedServers: 3 } }} />);

    expect(text(screen, 'plan-quota-row-connectedMachines')).toContain('2 of 5');
    expect(text(screen, 'plan-quota-row-concurrentAgents')).toContain('1 of 3');
    expect(text(screen, 'plan-quota-row-workflowRuns')).toContain('0 of 2');
    expect(text(screen, 'plan-quota-row-voiceAtOnce')).toContain('0 of 1');
    expect(text(screen, 'plan-quota-row-backupVault:sub')).toContain('Dec 5');
    expect(text(screen, 'plan-quota-row-extraManagedServers:sub')).toBe('Beyond the 3 in your plan');
    expect(text(screen, 'plan-quota-row-sandboxHours')).toContain('12.5 h left');
    expect(screen.getTextContent()).toContain('Storage and add-ons');
    // Nothing is held, so no row offers a reset and no balance is listed.
    expect(screen.findHostByTestId('plan-quota-reset-hosted_ingress_events')).toBeNull();
    expect(screen.findHostByTestId('plan-balance-resets')).toBeNull();
  });

  it('offers a held reset only on its own meter once it nears the limit, and lists the resets left', async () => {
    const screen = await renderScreen(<PlanQuotaSection data={pro({
      period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
      resets: [
        { grantId: 'grant-1', meter: 'hosted_ingress_events', amount: 25_000, claimExpiresAt: '2027-02-01T00:00:00.000Z' },
        { grantId: 'grant-2', meter: 'hosted_ingress_events', amount: 25_000, claimExpiresAt: '2027-03-01T00:00:00.000Z' },
      ],
      meters: [
        meter('hosted_ingress_events', 21_500, 25_000),
        meter('analytics_events', 250_000, 250_000),
        meter('voice_seconds', 10 * 60, 60 * 60),
      ],
    })} />);

    expect(screen.findHostByTestId('plan-quota-reset-hosted_ingress_events')).toBeTruthy();
    // At its cap but with no reset of its own, and an ordinary meter, offer nothing.
    expect(screen.findHostByTestId('plan-quota-reset-analytics_events')).toBeNull();
    expect(screen.findHostByTestId('plan-quota-reset-voice_seconds')).toBeNull();
    expect(screen.getTextContent()).toContain('2 left · each adds one full limit until the month ends · unused ones expire Jan 31');
  });

  it('keeps the month rows in place while the quota is still being read', async () => {
    const screen = await renderScreen(<PlanQuotaSection data={pro()} />);
    expect(screen.findHostByTestId('plan-quota-row-hosted_ingress_events')).toBeTruthy();
    expect(text(screen, 'plan-quota-row-hosted_ingress_events')).not.toContain(' of ');
    expect(text(screen, 'plan-quota-row-pinnedSessions')).toContain('212 · no limit');
    expect(text(screen, 'plan-quota-row-sessionHistory')).toContain('1 year kept');
  });
});
