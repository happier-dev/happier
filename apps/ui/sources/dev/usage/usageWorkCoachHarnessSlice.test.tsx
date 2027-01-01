import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { UsageCoachWidget } from '@/components/settings/usage/widgets/UsageCoachWidget';
import { UsageOutcomesWidget } from '@/components/settings/usage/widgets/UsageOutcomesWidget';
import { StorageSpecimen } from '@/components/dev/storage/StorageSpecimen';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { UsageStatesHarness } from './UsageStatesHarness';
import { createUsageCoachHarnessSlice, createUsageWorkHarnessSlice } from './usageWorkCoachHarnessSlice';

vi.mock('@/sync/sync', async () => ({ sync: (await import('@/dev/testkit/mocks/sync')).createSessionListHydrationSyncBoundary() }));

const { slice, query } = createUsageWorkHarnessSlice();
const widget = { slice, query, serverId: 'harness', model: { refresh: async () => {} } as never };

it('draws the made-up pull requests through the real Work owner', async () => {
  const screen = await renderScreen(<UsageOutcomesWidget {...widget} id="usage_outcomes" testID="bought" presentation={{ style: 'bought' }} />);
  expect(screen.getTextContent()).toMatch(/^Merged PRs ?4.*Branches shipped ?4/);
});

it('witnesses a finding for each made-up habit', async () => {
  const coached = createUsageCoachHarnessSlice(slice);
  expect(coached.coach?.findings.map(finding => finding.detectorId).sort()).toEqual(['anomalous_looping_usage', 'approval_friction',
    'cache_busting_prompt_changes', 'compaction_storms', 'duplicated_instructions', 'effort_audit', 'idle_recaching', 'mcp_overhead', 'repeated_file_reads', 'subagent_fanout']);
  const screen = await renderScreen(<UsageCoachWidget {...widget} slice={coached} id="usage_coach" testID="coach" />);
  expect(screen.getTextContent()).not.toBe('');
});

it('lists the made-up worktrees with the reason each stays', async () => {
  const screen = await renderScreen(<StorageSpecimen state="worktrees" />);
  expect(screen.getTextContent()).toContain('issues-282-309-pi-contract');
});

it('arranges the Work, Costs, Coach and Plans views on the states page', async () => {
  const screen = await renderScreen(<UsageStatesHarness />);
  for (const view of ['work.What it bought', 'work.Projects', 'costs.Cost per PR', 'coach.Coach', 'plans.Limits']) {
    expect(screen.findByTestId(`h.${view}`)).not.toBeNull();
  }
  // Every made-up plan has a price and two ended windows, so Plan fit draws its rows; no row blames a computer.
  expect(screen.findByTestId('h.body.plans.Plan fit.plan.lab@example.com')).not.toBeNull();
  expect(screen.getTextContent()).not.toContain(t('machine.unlistedMachine'));
});
