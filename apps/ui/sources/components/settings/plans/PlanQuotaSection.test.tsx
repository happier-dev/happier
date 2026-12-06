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

  it('keeps the month rows in place while the quota is still being read', async () => {
    const screen = await renderScreen(<PlanQuotaSection data={pro()} />);
    expect(screen.findHostByTestId('plan-quota-row-hosted_ingress_events')).toBeTruthy();
    expect(text(screen, 'plan-quota-row-hosted_ingress_events')).not.toContain(' of ');
    expect(text(screen, 'plan-quota-row-pinnedSessions')).toContain('212 · no limit');
    expect(text(screen, 'plan-quota-row-sessionHistory')).toContain('1 year kept');
  });
});
