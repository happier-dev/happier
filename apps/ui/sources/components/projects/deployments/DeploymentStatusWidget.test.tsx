import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import * as React from 'react';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { createDeploymentStatusItemFixture } from '@/dev/testkit/fixtures/deploymentStatusItemFixtures';
import { WidgetFrameBodyOpenContext, type WidgetFrameBodyOpen } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { t } from '@/text';
import { WidgetFrameBodyRowsContext } from '@/components/widgets/frame/widgetFrameBody';

const runtime = vi.hoisted(() => ({ fontScale: 1 }));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  const unistyles = await createUnistylesMock();
  const { theme, rt } = unistyles.useUnistyles();
  return { ...unistyles, useUnistyles: () => ({ theme, rt: { ...rt, fontScale: runtime.fontScale } }) };
});

const { DeploymentStatusWidgetView } = await import('./DeploymentStatusWidget');

afterEach(() => {
  runtime.fontScale = 1;
  standardCleanup();
});

const ITEMS = [
  createDeploymentStatusItemFixture({ id: 'billing', project: 'Billing service', title: 'Production', status: 'degraded' }),
  createDeploymentStatusItemFixture({ id: 'api', project: 'Public API', title: 'Production', status: 'down' }),
  createDeploymentStatusItemFixture({ id: 'shop', project: 'Storefront', title: 'Production', status: 'up' }),
  createDeploymentStatusItemFixture({ id: 'shop-staging', project: 'Storefront', title: 'Staging', status: 'up' }),
];

async function render(incomplete: boolean, rows = 8, items = ITEMS) {
  const lent: { open: WidgetFrameBodyOpen | null } = { open: null };
  let fitted: readonly string[] = [];
  const screen = await renderScreen(
    <WidgetFrameBodyRowsContext.Provider value={rows}>
      <WidgetFrameBodyOpenContext.Provider value={(open) => { lent.open = open; }}>
        <DeploymentStatusWidgetView items={items} pending={false} incomplete={incomplete} more={null} retry={null}
          lifetime={null} onFitted={(ids) => { fitted = ids; }} serverId="specimen-server" testID="status" />
      </WidgetFrameBodyOpenContext.Provider>
    </WidgetFrameBodyRowsContext.Provider>,
  );
  return { screen, lent, fitted };
}

it('says how many apps answer well and names the first that is down before one that is slow', async () => {
  const { screen } = await render(false);
  const summary = screen.findByTestId('status.summary');
  expect(summary).not.toBeNull();
  const text = screen.getTextContent();
  expect(text).toContain('2 of 4');
  expect(text).toContain('shown apps answering well');
  expect(text).toContain('Public API:');
});

it('keeps the fitted history column outside the Environment open target', async () => {
  const { screen } = await render(false);
  await reportCollectionLayout(screen, 'status.table');

  const row = screen.findByTestId('status.environment.billing');
  const historyId = 'status.environment.billing:column:history';
  expect(screen.findByTestId(historyId)).not.toBeNull();
  expect(row).not.toBeNull();
  expect(row!.findAll((node) => node.props.testID === historyId)).toHaveLength(0);
});

it('states no figure over a list that is not complete', async () => {
  const { screen } = await render(true);
  expect(screen.findByTestId('status.summary')).toBeNull();
});

it('leaves what does not fit to the frame footer', async () => {
  const { lent } = await render(false, 4);
  expect(lent.open?.attention).toMatch(/more/);
});

it('shows loading in the summary and row while fitted health is pending and a settled unknown afterward', async () => {
  const item = ITEMS[0]!;
  const pending = { ...item, healthAggregate: undefined };
  const { screen } = await render(false, 8, [pending]);
  const loading = t('common.loading');
  const unknown = t('projects.deployments.healthUnknown');
  expect(screen.getTextContent()).toContain(loading);
  expect(screen.getTextContent()).not.toContain(unknown);
  expect(screen.findByTestId('status.coverage-loading-spinner')).not.toBeNull();
  expect(screen.getTextContent()).toContain(`Production · ${loading}`);

  const settled = await render(false, 8, [{ ...item,
    healthAggregate: { ...item.healthAggregate!, status: 'unknown', savedChecksUnavailable: true, members: [] } }]);
  expect(settled.screen.getTextContent()).toContain(unknown);
  expect(settled.screen.getTextContent()).not.toContain(loading);
});

it('says an App without a running version is not deployed instead of loading its health', async () => {
  const item = ITEMS[2]!;
  const { activeDeploymentId: _none, ...runtimeTargetLink } = item.runtimeTargetLink!;
  const idle = { ...item, runtimeTargetLink, currentDeployment: null, healthAggregate: undefined };
  const { screen } = await render(false, 8, [idle, ITEMS[3]!]);
  expect(screen.getTextContent()).toContain(`Production · ${t('projects.deployments.services.filterNotDeployed')}`);
  expect(screen.getTextContent()).not.toContain(t('common.loading'));
  expect(screen.getTextContent()).toContain('1 of 1');

  const alone = await render(false, 8, [idle]);
  expect(alone.screen.findByTestId('status.summary')).toBeNull();
  expect(alone.screen.findByTestId('status.coverage')).toBeNull();
});

it('reports observed Apps without waiting for health outside the fitted rows', async () => {
  const unseen = { ...ITEMS[3]!, healthAggregate: undefined };
  const { screen, fitted } = await render(false, 4, [ITEMS[0]!, ITEMS[1]!, ITEMS[2]!, unseen]);
  expect(fitted).toEqual(['billing', 'api']);
  expect(screen.getTextContent()).toContain('0 of 2');
  expect(screen.getTextContent()).toContain('shown apps answering well');
  expect(screen.findByTestId('status.environment.shop-staging')).toBeNull();
});

it('fits and demands one fewer whole Environment when a scaled compact summary stacks its label', async () => {
  runtime.fontScale = 1.5;
  let fitted: readonly string[] = [];
  const screen = await renderScreen(
    <WidgetFrame frameStyle="card" placement="home" title="Status" testID="frame"
      widgetPresentation={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}
      body={{ kind: 'content', children: <DeploymentStatusWidgetView items={ITEMS} pending={false} incomplete={false}
        more={null} retry={null} lifetime={null} onFitted={(ids) => { fitted = ids; }}
        serverId="specimen-server" testID="compact-status" /> }} />,
  );
  const viewport = screen.findByTestId('frame.viewportBody')!;
  const measure = (width: number) => act(async () => viewport.props.onLayout({ nativeEvent: { layout: { width, height: 224 } } }));

  await measure(176);
  expect(fitted).toEqual(['billing']);
  expect(screen.findByTestId('compact-status.summary')).not.toBeNull();
  expect(screen.findByTestId('compact-status.environment.billing')).not.toBeNull();
  expect(screen.findByTestId('compact-status.environment.api')).toBeNull();
  expect(screen.getTextContent()).toContain('shown app answering well');

  await measure(580);
  expect(fitted).toEqual(['billing', 'api']);
  expect(screen.findByTestId('compact-status.environment.api')).not.toBeNull();
});
