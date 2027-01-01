import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it } from 'vitest';

import type { AccountPlanResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { buildPlanQuotaGroups } from '@/components/plans/planQuotaRows';
import { t } from '@/text';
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

  it('says that a running cloud computer holds hours, only while one runs', () => {
    const data = pro({ period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [], live: { connectedMachines: 1, concurrentAgents: 0,
      workflowRuns: 0, activeVoiceSessions: 0, extraAlwaysOnServers: 0, sandboxAvailableMillicredits: 3_500, sandboxIncludedMillicredits: 3_500 } });
    const note = (cloudComputerRunning: boolean) => buildPlanQuotaGroups({ ...data, limits: { ...data.limits, cloudComputerHoursPerMonth: 5 } }, 'en', cloudComputerRunning)
      .flatMap(group => group.rows).find(row => row.id === 'cloudComputerHours')?.note;
    expect(note(true)).toBe(t('cloudComputers.heldWhileOn'));
    expect(note(false)).toBeUndefined();
  });

  it('keeps the hours a plan includes apart from those credited on top', async () => {
    const data = pro({ period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [], live: { connectedMachines: 1, concurrentAgents: 0,
      workflowRuns: 0, activeVoiceSessions: 0, sandboxAvailableMillicredits: 12_000, sandboxIncludedMillicredits: 10_000, sandboxPurchasedMillicredits: 10_000 } });
    const groups = buildPlanQuotaGroups({ ...data, limits: { ...data.limits, cloudComputerHoursPerMonth: 30 } }, 'en');
    const row = (id: string) => groups.flatMap(group => group.rows).find(candidate => candidate.id === id);
    // 20 of the 30 included are used, whatever was credited.
    expect(row('cloudComputerHours')).toMatchObject({ value: '10 of 30 h left', fillPct: expect.closeTo(66.7, 1) });
    // A computer that is on holds 8 of the 10 added ones, as the machine picker says.
    expect(row('addedCloudHours')).toMatchObject({ label: 'Added cloud hours', value: '2\u00a0h left', sub: 'Used after the included hours' });
  });

  it('shows only the available added hours when there is no included allowance', () => {
    const data = pro({ period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [], live: { connectedMachines: 1, concurrentAgents: 0,
      workflowRuns: 0, activeVoiceSessions: 0, extraAlwaysOnServers: 0, sandboxAvailableMillicredits: 2_000, sandboxPurchasedMillicredits: 10_000 } });
    const rows = buildPlanQuotaGroups(data, 'en').flatMap(group => group.rows);
    expect(rows.find(row => row.id === 'cloudComputerHours')).toBeUndefined();
    expect(rows.find(row => row.id === 'addedCloudHours')).toMatchObject({ value: '2\u00a0h left' });
  });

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

  it('marks measured use over a zero quota while leaving an unnamed limit neutral', async () => {
    const screen = await renderScreen(<PlanQuotaSection data={pro({
      period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
      meters: [
        meter('hosted_ingress_events', 5, 0),
        meter('growth_crawl_pages', 0, 0),
        meter('analytics_events', 5, null),
        meter('voice_seconds', 120, 60),
      ],
    })} />);

    const valueColor = (metric: Meter['metric']) => {
      const row = screen.findHostByTestId(`plan-quota-row-${metric}`)!;
      const value = row.findAll(node => node.props.tabularNumbers === true)[0]!;
      return StyleSheet.flatten(value.props.style).color;
    };
    expect(screen.findHostByTestId('plan-quota-row-growth_crawl_pages')).toBeNull();
    expect(valueColor('analytics_events')).not.toBe(valueColor('voice_seconds'));
    expect(valueColor('hosted_ingress_events')).toBe(valueColor('voice_seconds'));
  });

  it('reads the live counts against their limits, the Vault as its measured day, and the cloud computer hours left', async () => {
    const data = pro({
      period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
      live: {
        connectedMachines: 2, concurrentAgents: 1, workflowRuns: 0, activeVoiceSessions: 0, extraAlwaysOnServers: 1,
        sandboxAvailableMillicredits: 24_500, sandboxIncludedMillicredits: 24_500, backupVaultBytesEstimate: 3_400_000_000, backupVaultMeasuredDay: '2026-12-05',
      },
      meters: [meter('hosted_ingress_events', 1_200, 25_000)],
    });
    const screen = await renderScreen(<PlanQuotaSection data={{ ...data, limits: { ...data.limits,
      registeredPersistentMachinesMax: 5, concurrentInteractiveRuns: 3, automationConcurrentRuns: 2,
      voiceConcurrentSessions: 1, includedManagedServers: 3, cloudComputerHoursPerMonth: 30 } }} />);

    expect(text(screen, 'plan-quota-row-connectedMachines')).toContain('2 of 5');
    expect(text(screen, 'plan-quota-row-concurrentAgents')).toContain('1 of 3');
    expect(text(screen, 'plan-quota-row-workflowRuns')).toContain('0 of 2');
    expect(text(screen, 'plan-quota-row-voiceAtOnce')).toContain('0 of 1');
    expect(text(screen, 'plan-quota-row-backupVault:sub')).toContain('Dec 5');
    expect(text(screen, 'plan-quota-row-extraManagedServers:sub')).toBe('Beyond the 3 in your plan');
    expect(text(screen, 'plan-quota-row-cloudComputerHours')).toContain('24.5 of 30 h left');
    expect(text(screen, 'plan-quota-row-cloudComputerHours:sub')).toBe('Preview, may change');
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

  describe('an upcoming lower limit', () => {
    const quota: AccountPlanResponseV1['quota'] = {
      period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z',
      live: { connectedMachines: 12, concurrentAgents: 7, workflowRuns: 4, activeVoiceSessions: 0, extraAlwaysOnServers: 1, sandboxAvailableMillicredits: 0 },
      meters: [
        meter('hosted_ingress_events', 14_200, 25_000),
        meter('analytics_events', 182_300, 250_000),
        meter('voice_seconds', 18 * 60, 60 * 60),
      ],
    };
    /** Pro with one extra managed server bought: the plan includes 3, the limit in force is 4. */
    const withLimits = (upcomingChange?: AccountPlanResponseV1['upcomingChange']): AccountPlanResponseV1 => {
      const data = pro(quota);
      return {
        ...data,
        limits: { ...data.limits, pinnedSessions: null, registeredPersistentMachinesMax: 50, concurrentInteractiveRuns: 250,
          automationConcurrentRuns: 25, voiceConcurrentSessions: 1, includedManagedServers: 3, managedServers: 4,
          includedServerMonitors: 25, voiceMinutesPerMonth: 60, hostedIngressEventsPerMonth: 25_000 },
        usage: { ...data.usage, managedServers: 4 },
        ...(upcomingChange ? { upcomingChange } : {}),
      };
    };
    const on = (changes: NonNullable<AccountPlanResponseV1['upcomingChange']>['changes']) =>
      withLimits({ effectiveAt: '2027-02-01T12:00:00.000Z', changes });
    const rowIds = (screen: Awaited<ReturnType<typeof renderScreen>>) => [...new Set(screen.root
      .findAll((node) => typeof node.props.testID === 'string' && /^plan-quota-row-[A-Za-z_]+$/.test(node.props.testID))
      .map((node) => node.props.testID as string))];
    const markerLeft = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) =>
      Object.assign({}, ...[screen.findHostByTestId(`plan-quota-row-${id}:bar:marker`)?.props.style].flat(Infinity).filter(Boolean)).left;

    it('says how much of the managed-server limit the plan includes and how much was added (F2)', async () => {
      const screen = await renderScreen(<PlanQuotaSection data={withLimits()} />);
      // The limit in force stays the value; its line names the plan's share and the bought one.
      expect(text(screen, 'plan-quota-row-managedServers')).toContain('4 of 4');
      const sub = text(screen, 'plan-quota-row-managedServers:sub');
      expect(sub).toContain('3 in your plan');
      expect(sub).toContain('1 added');
      expect(sub).not.toContain('Included in your plan');
    });

    it.each(['hostedIngressEventsPerMonth', 'webhookDeliveriesPerMonth'])('shows a lower %s on its own quota row', async limitKey => {
      const before = await renderScreen(<PlanQuotaSection data={withLimits()} />);
      const ids = rowIds(before);
      const plain = new Map(ids.map((id) => [id, text(before, id)]));
      expect(before.findHostByTestId('plan-quota-note')).toBeNull();
      expect(ids.filter((id) => before.findHostByTestId(`${id}:bar:marker`))).toEqual([]);
      await before.unmount();

      const screen = await renderScreen(<PlanQuotaSection data={on([
        { path: `plans.pro.limits.${limitKey}`, from: 25_000, to: 20_000 },
      ])} />);

      const sub = text(screen, 'plan-quota-row-hosted_ingress_events:sub');
      expect(sub).toContain('20,000');
      expect(sub).toContain('Feb 1');
      // Today's limit stays the value: it is the one in force.
      expect(text(screen, 'plan-quota-row-hosted_ingress_events')).toContain('14,200 of 25,000');
      expect(markerLeft(screen, 'hosted_ingress_events')).toBe('80%');
      expect(rowIds(screen)).toEqual(ids);
      for (const id of ids.filter((entry) => entry !== 'plan-quota-row-hosted_ingress_events')) {
        expect(text(screen, id)).toBe(plain.get(id));
        expect(screen.findHostByTestId(`${id}:bar:marker`)).toBeNull();
      }
      expect(screen.findHostByTestId('plan-quota-note')).toBeNull();
    });

    it('shows a scheduled cut to zero included cloud-computer hours without changing hours left', async () => {
      const data = on([{ path: 'plans.pro.limits.cloudComputerHoursPerMonth', from: 30, to: 0 }]);
      const screen = await renderScreen(<PlanQuotaSection data={{
        ...data,
        limits: { ...data.limits, cloudComputerHoursPerMonth: 30 },
        quota: { ...quota, live: { ...quota.live!, sandboxAvailableMillicredits: 24_500, sandboxIncludedMillicredits: 24_500 } },
      }} />);

      expect(text(screen, 'plan-quota-row-cloudComputerHours')).toContain('24.5 of 30 h left');
      expect(text(screen, 'plan-quota-row-cloudComputerHours:sub')).toContain('0 h');
      expect(text(screen, 'plan-quota-row-cloudComputerHours:sub')).toContain('Feb 1');
    });

    it('says each lowered limit in its row in the row’s own unit, and folds the limits with no row into one note', async () => {
      const screen = await renderScreen(<PlanQuotaSection data={on([
        { path: 'graceDays', from: 90, to: 60 },
        { path: 'plans.pro.limits.includedServerMonitors', from: 25, to: 20 },
        { path: 'plans.pro.limits.hostedIngressEventsPerMonth', from: 25_000, to: 20_000 },
        { path: 'plans.pro.limits.subagentRetentionDays', from: 30, to: 14 },
        { path: 'plans.pro.limits.voiceMinutesPerMonth', from: 60, to: 45 },
        { path: 'plans.pro.limits.includedManagedServers', from: 3, to: 2 },
        { path: 'plans.pro.limits.sessionRetentionDays', from: 365, to: 90 },
        { path: 'plans.pro.limits.artifactStorageBytes', from: 5_000_000_000, to: 2_000_000_000 },
        { path: 'plans.pro.limits.pinnedSessions', from: null, to: 500 },
      ])} />);

      expect(text(screen, 'plan-quota-row-serverMonitors:sub')).toContain('20 ');
      expect(markerLeft(screen, 'serverMonitors')).toBe('80%');
      expect(text(screen, 'plan-quota-row-hosted_ingress_events:sub')).toContain('20,000');
      // The plan's allowance is minutes; the meter counts seconds.
      expect(text(screen, 'plan-quota-row-voice_seconds:sub')).toContain('45 min');
      expect(markerLeft(screen, 'voice_seconds')).toBe('75%');
      // The plan includes one server fewer; the extra one bought stays, so 4 becomes 3.
      expect(text(screen, 'plan-quota-row-managedServers')).toContain('4 of 4');
      expect(text(screen, 'plan-quota-row-managedServers:sub')).toContain('3 ');
      expect(markerLeft(screen, 'managedServers')).toBe('75%');
      expect(text(screen, 'plan-quota-row-cloudFiles:sub')).toMatch(/\b2\sGB/);
      expect(markerLeft(screen, 'cloudFiles')).toBe('40%');
      // A period and a limit that does not exist yet have nothing to tick.
      expect(text(screen, 'plan-quota-row-sessionHistory:sub')).toContain('90 days');
      expect(screen.findHostByTestId('plan-quota-row-sessionHistory:bar:marker')).toBeNull();
      expect(text(screen, 'plan-quota-row-pinnedSessions:sub')).toContain('500');
      expect(text(screen, 'plan-quota-row-pinnedSessions')).toContain('212 · no limit');
      expect(screen.findHostByTestId('plan-quota-row-pinnedSessions:bar:marker')).toBeNull();
      // A row keeps its own state note beside the change.
      expect(text(screen, 'plan-quota-row-managedServers')).toContain('All in use');

      expect(screen.findAllHostsByTestId('plan-quota-note')).toHaveLength(1);
      const note = text(screen, 'plan-quota-note')!;
      expect(note).toContain('Feb 1');
      expect(note).toContain('14 days');
      expect(note).toContain('60 days');
      // No summary repeats a limit that has a row.
      expect(note).not.toContain('20,000');
    });

    it('ignores a change this client does not know and keeps the page as it is', async () => {
      const before = await renderScreen(<PlanQuotaSection data={withLimits()} />);
      const ids = rowIds(before);
      const plain = ids.map((id) => text(before, id));
      await before.unmount();

      const screen = await renderScreen(<PlanQuotaSection data={on([
        { path: 'plans.pro.limits.somethingNewPerMonth', from: 10, to: 5 },
        { path: 'somewhere.else', from: 3, to: 1 },
        { path: 'plans.pro.limits.hostedHomesMax', from: 2, to: 1 },
      ])} />);

      expect(rowIds(screen)).toEqual(ids);
      expect(ids.map((id) => text(screen, id))).toEqual(plain);
      expect(screen.findHostByTestId('plan-quota-note')).toBeNull();
    });

    it('says the change on a month row before the month’s quota is read', async () => {
      const data = on([{ path: 'plans.pro.limits.hostedIngressEventsPerMonth', from: 25_000, to: 20_000 }]);
      const { quota: _quota, ...launch } = data;
      const screen = await renderScreen(<PlanQuotaSection data={launch} />);

      expect(text(screen, 'plan-quota-row-hosted_ingress_events:sub')).toContain('20,000');
      expect(screen.findHostByTestId('plan-quota-row-hosted_ingress_events:bar:marker')).toBeNull();
    });
  });

  it('keeps the month rows in place while the quota is still being read', async () => {
    const screen = await renderScreen(<PlanQuotaSection data={pro()} />);
    expect(screen.findHostByTestId('plan-quota-row-hosted_ingress_events')).toBeTruthy();
    expect(text(screen, 'plan-quota-row-hosted_ingress_events')).not.toContain(' of ');
    expect(text(screen, 'plan-quota-row-pinnedSessions')).toContain('212 · no limit');
    expect(text(screen, 'plan-quota-row-sessionHistory')).toContain('1 year kept');
  });
});
