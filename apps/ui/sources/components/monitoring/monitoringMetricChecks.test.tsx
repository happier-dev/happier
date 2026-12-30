import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

// The real page over the specimen's checks, under the canonical Account/RPC boundary.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
const { MetricChecksSpecimen } = await import('@/components/dev/deployments/MetricChecksSpecimen');

afterEach(async () => {
  standardCleanup();
  await account.reset();
  rpc.reset();
});

type Menu = Readonly<{ secondaryActions: readonly Readonly<{ id: string; subtitle?: string }>[]; onSecondaryAction: (id: string) => void }>;
const rowId = (name: string) => `monitoring.metric.row.automation-${name}.trigger-1`;

it('puts a crossed number first, offers a menu only for the person’s own checks, and moves a stopped one to Stopped', async () => {
  const screen = await renderScreen(<MetricChecksSpecimen state="mixed" view="list" />);
  const menu = (name: string) => screen.root.findAll((node) => node.props.testID === rowId(name)
    && typeof node.props.onSecondaryAction === 'function')[0]?.props as Menu | undefined;
  const order = (first: string, then: string) => {
    const text = screen.getTextContent();
    expect(text.indexOf(first)).toBeGreaterThanOrEqual(0);
    expect(text.indexOf(then)).toBeGreaterThan(text.indexOf(first));
  };
  order('Money paid back this week', 'littlekiln.example');
  order('littlekiln.example', 'Baskets that are bought');
  expect(menu('baskets')?.secondaryActions.map(({ id }) => id)).toEqual(['check-now', 'pause', 'change', 'stop']);
  expect(menu('baskets')?.secondaryActions.at(-1)?.subtitle).toBe('What it saw is kept');
  expect(menu('orders')?.secondaryActions.map(({ id }) => id)).toEqual(['check-now', 'resume', 'change', 'stop']);
  // Until when it is paused stands where it can go on, not in its row.
  expect(menu('orders')?.secondaryActions[1]?.subtitle).toMatch(/^Paused until \S/);
  expect(menu('packed')).toBeUndefined();
  await act(async () => menu('baskets')!.onSecondaryAction('stop'));
  expect(menu('baskets')?.secondaryActions.map(({ id }) => id)).toEqual(['resume']);
  order('Glaze in the store room', 'Baskets that are bought');
}, 60_000);

it('counts as needing the person exactly the checks under Needs you, and shows what each number’s stored looks say', async () => {
  const screen = await renderScreen(<MetricChecksSpecimen state="mixed" view="list" />);
  const glance = screen.root.findAll((node) => node.props.testID === 'monitoring.glance.needYou')[0];
  const text = screen.getTextContent();
  const section = text.slice(text.lastIndexOf('Needs you'));
  // A colleague's number past its limit ("Glaze in the store room") is theirs, so it is neither here nor counted.
  const own = ['Newsletter signups', 'Money paid back this week', 'Money spent on ads'];
  const first = Math.max(...own.map((name) => section.indexOf(name)));
  expect(own.every((name) => section.includes(name))).toBe(true);
  expect(section.indexOf('littlekiln.example')).toBeGreaterThan(first);
  expect(section.indexOf('Glaze in the store room')).toBeGreaterThan(first);
  expect(glance?.props.children).toBe('3 need you');
  const row = (name: string) => JSON.stringify(screen.root.findAll((node) => node.props.testID === rowId(name)
    && typeof node.props.onSecondaryAction === 'function')[0]?.findAll((node) => typeof node.type === 'string')
    .flatMap((node) => node.children.filter((child) => typeof child === 'string')));
  expect(row('baskets')).toContain('100%');
  expect(row('signups')).toMatch(/Below\s50/);
  expect(row('ads')).toContain('Can’t be read');
  expect(row('orders')).toMatch(/Above\s25/);
  expect(row('orders')).toContain('Paused');
  expect(row('orders')).not.toContain('Until');
}, 60_000);

it('looks from a row’s menu and says so in the row', async () => {
  const screen = await renderScreen(<MetricChecksSpecimen state="mixed" view="list" />);
  const row = () => screen.root.findAll((node) => node.props.testID === rowId('baskets') && typeof node.props.onSecondaryAction === 'function')[0]!;
  const words = () => row().findAll((node) => typeof node.type === 'string').flatMap((node) => node.children.filter((child) => typeof child === 'string')).join('');
  const menu = () => row().props as Menu;
  expect(menu().secondaryActions[0]?.subtitle).toBe('Uses no AI');
  await act(async () => menu().onSecondaryAction('check-now'));
  expect(words()).toContain('Looking now');
  await vi.waitFor(async () => { await act(async () => {}); expect(words()).toContain('read just now'); }, { timeout: 5_000 });
}, 60_000);

it('pauses at once for the morning that is pressed, and says why when it could not', async () => {
  const { PauseMetricCheckSheet } = await import('@/components/projects/deployments/PauseMetricCheckSheet');
  const asked: number[] = [];
  let refuse = true;
  let closed = 0;
  const screen = await renderScreen(<PauseMetricCheckSheet onClose={() => { closed += 1; }} onPause={async (until) => {
    asked.push(until);
    if (refuse) throw new WorkflowActionError({ rawCode: 'home_unreachable', message: 'You’re offline. Nothing was changed.' });
  }} />);
  const press = async () => { await act(async () => { screen.root.findAll((node) => node.props.testID === 'pause-check.tomorrow'
    && typeof node.props.onPress === 'function')[0]!.props.onPress(); }); };
  await press();
  expect(closed).toBe(0);
  const reason = () => screen.root.findAll((node) => node.props.testID === 'pause-check.status')[0]?.props.children as string | undefined;
  expect(reason()).toMatch(/\S/);
  refuse = false;
  await press();
  expect(closed).toBe(1);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  expect(asked).toEqual([tomorrow.getTime(), tomorrow.getTime()]);
}, 60_000);
