import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDeploymentReadControllerV1,
  type DeploymentReadControllerV1,
  type DeploymentAccountDomainReadItemV1,
  type DeploymentReadTransportV1,
  type DeploymentReadResultV1,
} from '@happier-dev/deployments';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { AppShellColumnContext } from '@/components/navigation/shell/appRail/appShellColumnContext';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';
import {
  act,
  createDeferred,
  renderScreen as renderScreenWithoutAuth,
  standardCleanup,
  waitForTestEvent,
} from '@/dev/testkit';
import { t } from '@/text';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

beforeEach(() => {
  primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
});
afterEach(resetServerFeaturesClientForTests);

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
// The window is the platform boundary: a phone-width window, as the device-type owner reads it.
const phoneWindow = vi.hoisted(() => ({ on: false }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/utils/platform/responsive')>();
  return { ...original, useDeviceType: () => (phoneWindow.on ? 'phone' : original.useDeviceType()) };
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
afterEach(() => {
  routerMock.spies.push.mockClear();
  phoneWindow.on = false;
});
afterEach(standardCleanup);

const { AllDeploymentsView } = await import('./AllDeploymentsScreen');
const { useDeploymentCollection } = await import('./useDeploymentReads');
const { AuthProvider } = await import('@/auth/context/AuthContext');

function renderScreen(body: React.ReactNode) {
  return renderScreenWithoutAuth(<AuthProvider initialCredentials={null}>{body}</AuthProvider>);
}

const shown = { mounted: true, visible: true, focused: true };
type ListResult = DeploymentReadResultV1<DeploymentEnvironmentCollectionV1>;

function environment(id: string, projectSourceId: string, title: string,
  labels: Readonly<{ projectSourceName?: string | null; liveVersionTitle?: string | null }> = {}) {
  return {
    environment: createDeploymentEnvironmentHeaderV1({ id, projectSourceId }),
    title,
    currentDeployment: null,
    ...labels,
  };
}
const page = (
  items: DeploymentEnvironmentCollectionV1['items'],
  extra: Partial<{
    nextCursor: string | null;
    coverage: 'complete' | 'partial';
  }> = {},
): ListResult => ({
  ok: true,
  value: {
    items,
    nextCursor: extra.nextCursor ?? null,
    ...(extra.coverage ? { coverage: extra.coverage } : {}),
  },
});

/** The network boundary only: the Account-wide controller, its paging and the page composition run for real. */
function controllerFor(list: (cursor: string | undefined) => ListResult, extra: Partial<DeploymentReadTransportV1> = {}) {
  const calls: (string | undefined)[] = [];
  const transport: DeploymentReadTransportV1 = {
    listEnvironments: async (_scope, query) => {
      calls.push(query?.cursor);
      return list(query?.cursor);
    },
    readEnvironment: async () => ({
      ok: false,
      failure: { code: 'deployment_unavailable', retryable: true },
    }),
    listHistory: async () => ({
      ok: false,
      failure: { code: 'deployment_unavailable', retryable: true },
    }),
    readReceipt: async () => ({
      ok: false,
      failure: { code: 'deployment_unavailable', retryable: true },
    }),
    ...extra,
  };
  const controller = createDeploymentReadControllerV1({
    scope: { serverId: 'home', accountId: 'account-owner' },
    transport,
  });
  return { controller, calls };
}

function Page(props: Readonly<{ controller: DeploymentReadControllerV1; view?: 'apps' | 'databases' | 'domains' }>) {
  const read = useDeploymentCollection(props.controller, shown);
  return <AllDeploymentsView read={read} serverId="home" controller={props.controller} demand={shown} view={props.view} />;
}

async function render(controller: DeploymentReadControllerV1, ready: string) {
  const screen = await renderScreen(<Page controller={controller} />);
  await act(async () => {
    await waitForTestEvent(
      screen.subscribe,
      () => screen.findByTestId(ready),
      (node) => node !== null,
    );
  });
  return screen;
}

describe('Projects → All deployments', () => {
  it('marks a saved Environment without a runtime as unlinked', async () => {
    const { Icon } = await import('@/components/ui/icons/Icon');
    const { controller } = controllerFor(() => page([{
      ...environment('env-unlinked', 'source-shop', 'Production'),
      environment: createDeploymentEnvironmentHeaderV1({ id: 'env-unlinked', projectSourceId: 'source-shop', runtimeTargetLinkId: undefined }),
    }]));
    const rowId = 'all-deployments.row.env-unlinked';
    const screen = await render(controller, rowId);
    try {
      const icons = screen.findByTestId(`${rowId}:cell`)!.findAllByType(Icon).map(node => node.props.name);
      expect(icons).toContain('link-break');
      expect(icons).not.toContain('hard-drives');
    } finally { await screen.unmount(); controller.retire(); }
  });

  // SERVICES-ACCEPT-1116 F7: the phone title flipped "All services ⌄" (Apps) ↔ "Services" and moved the views 2 px. The
  // page is Services on every view (lab svcHead); Apps carries its saved view under the views, as the Workflows home does.
  it('keeps one title, Services, on every view and carries the Apps saved view under the views', async () => {
    const { t } = await import('@/text');
    const { controller } = controllerFor(() => page([environment('env-shop', 'source-shop', 'Production', { projectSourceName: 'storefront' })]));
    try {
      for (const view of ['apps', 'domains'] as const) {
        const screen = await renderScreen(<Page controller={controller} view={view} />);
        await act(async () => {
          await waitForTestEvent(screen.subscribe, () => screen.findByTestId('services.views'), (node) => node !== null);
        });
        const head = screen.root.findAll((node) => node.props.testID === 'all-deployments.header' && 'search' in node.props)[0]!;
        expect(head.props.title).toBe(t('projects.deployments.services.title'));
        expect(head.props.titleControl).toBeUndefined();
        expect(screen.findByTestId('services-page-space-title') !== null).toBe(view === 'apps');
        await screen.unmount();
      }
    } finally { controller.retire(); }
  });

  it('runs one page saved-view header only on Apps without a Services column', async () => {
    const services = await import('./useServicesListView');
    const listView = vi.spyOn(services, 'useServicesListView');
    const spaceHeader = vi.spyOn(services, 'useServicesSpaceHeader');
    const { controller } = controllerFor(() => page([environment('env-shop', 'source-shop', 'Production')]));
    const screen = await renderScreen(<Page controller={controller} />);
    try {
      await act(async () => {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('services-page-space-title'), node => node !== null);
      });
      expect(new Set(spaceHeader.mock.calls.map(([, id]) => id))).toEqual(new Set(['services-page-space']));
      listView.mockClear();
      spaceHeader.mockClear();
      await screen.update(<AppShellColumnContext.Provider value={{ present: true, columnVisible: true }}>
        <Page controller={controller} />
      </AppShellColumnContext.Provider>);
      expect(screen.findByTestId('services-page-space-title')).toBeNull();
      expect(spaceHeader).toHaveBeenCalledTimes(0);

      listView.mockClear();
      await screen.update(<Page controller={controller} view="domains" />);
      const header = screen.root.findAll(node => node.props.testID === 'all-deployments.header' && 'search' in node.props)[0]!;
      expect(header.props.search).toBeNull();
      expect(listView).toHaveBeenCalledTimes(0);
      expect(spaceHeader).toHaveBeenCalledTimes(0);
    } finally {
      await screen.unmount();
      controller.retire();
      listView.mockRestore();
      spaceHeader.mockRestore();
    }
  });

  it('keeps other Services views reachable while Apps is loading', async () => {
    const held = createDeferred<ListResult>();
    const { controller } = controllerFor(() => page([]), { listEnvironments: () => held.promise });
    try {
      const screen = await render(controller, 'all-deployments.loading');
      expect(screen.findByTestId('services.views')).not.toBeNull();
    } finally { controller.retire(); held.resolve(page([])); }
  });

  it('opens a Project with only a removed Environment from the Services rail and keeps its row in All deployments', async () => {
    const { ServicesColumnView } = await import('./ServicesColumn');
    const live = environment('live-app', 'live-project', 'Live app', { projectSourceName: 'Live app' });
    const retired = environment('removed-app', 'removed-project', 'Removed app', { projectSourceName: 'Removed app' });
    retired.environment = { ...retired.environment, deletedAtMs: 1 };
    const { controller } = controllerFor(() => page([live, retired]));
    const navigate = vi.fn();
    function AppAndRail() {
      const read = useDeploymentCollection(controller, shown);
      return <>
        <AllDeploymentsView read={read} serverId="home" controller={controller} demand={shown} />
        <ServicesColumnView read={read} serverId="home" lifetime={null} selection={null} controller={controller}
          create={null} pinnedEnvironmentIds={[]} onTogglePinned={() => {}} onNavigate={navigate}
          grouping="project" onGroupingChange={() => {}} />
      </>;
    }
    const screen = await renderScreen(<AppAndRail />);
    try {
      await act(async () => {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('all-deployments.row.removed-app'), node => node !== null);
      });
      expect(screen.findByTestId('all-deployments.row.live-app')).not.toBeNull();
      expect(screen.findByTestId('services-column:environment:live-app')).not.toBeNull();
      await screen.pressByTestIdAsync('services-column:project:removed-project');
      expect(navigate.mock.calls[0]?.[0]).toContain('removed-project');
      await screen.pressByTestIdAsync('all-deployments.row.removed-app');
      expect(routerMock.spies.push.mock.lastCall?.[0]).toMatchObject({
        params: expect.objectContaining({ projectSourceId: 'removed-project', deploymentEnvironment: 'removed-app' }),
      });
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('shows the same stopped service and Environment health in Services and its Project rail', async () => {
    const { projectDeploymentHealthFactsV1 } = await import('@happier-dev/deployments');
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentReceiptHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { DeploymentEnvironmentCollection } = await import('./DeploymentEnvironmentCollection');
    const { ServicesColumnView } = await import('./ServicesColumn');
    const base = createDeploymentEnvironmentDetailV1();
    const environment = { ...base.environment, serverId: 'home' };
    const targetLink = base.targetLinks[0]!.targetLink;
    const member = targetLink.members[0]!;
    const { aggregate, leadingCause } = projectDeploymentHealthFactsV1({
      environment, targetLink, observations: [{
        environmentId: environment.id, targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision,
        machineId: member.machineId, installationId: member.installationId, role: 'runtime',
        source: { kind: 'native' }, observedAtMs: 1, services: [{ serviceId: 'web', name: 'web',
          observation: { status: 'down', observedAtMs: 1, expectedDown: 'stop' } }],
      }], savedChecks: [{ environmentId: environment.id, sourceInstanceId: 'check-source', automationId: 'check-automation',
        triggerId: 'check-trigger', checkId: 'check-http', name: 'HTTP · another port', status: 'down' }],
    });
    const row = { environment, title: 'Staging', projectSourceName: 'Storefront', runtimeTargetLink: targetLink,
      currentDeployment: createDeploymentReceiptHeaderV1({ environmentId: environment.id, state: 'succeeded' }) };
    const sibling = { environment: { ...environment, id: 'other-environment' }, title: 'Production' };
    const deliverHealth = (publish: (id: string, value: typeof aggregate, cause: typeof leadingCause) => void) =>
      publish(environment.id, aggregate, leadingCause);
    const { controller, calls } = controllerFor(() => page([row, sibling]), {
      observeEnvironmentCollectionHealth: (_scope, _items, publish) => {
        deliverHealth(publish);
        return () => {};
      },
    });
    function AppAndRail() {
      const read = useDeploymentCollection(controller, shown);
      return <>
        <AllDeploymentsView read={read} serverId="home" controller={controller} demand={shown} />
        <DeploymentEnvironmentCollection items={read.snapshot.value?.items ?? null} selectedId={environment.id}
          stale={null} drafting={false} onAdd={null} onSelect={() => {}} />
        <ServicesColumnView read={read} serverId="home" lifetime={null}
          selection={{ kind: 'project', projectSourceId: environment.projectSourceId }} controller={controller}
          create={null} pinnedEnvironmentIds={[]} onTogglePinned={() => {}} onNavigate={() => {}}
          grouping="all" onGroupingChange={() => {}} />
      </>;
    }
    const appsRow = `all-deployments.row.${environment.id}`;
    const railRow = `project-deployments.rail.row.${environment.id}`;
    const textOf = (screen: Awaited<ReturnType<typeof renderScreen>>, id: string) =>
      screen.findByTestId(id)!.findAll(() => true).map(node => node.props.children)
        .filter((child): child is string => typeof child === 'string').join(' ');
    const screen = await renderScreen(<AppAndRail />);
    try {
      await act(async () => {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId(appsRow), node => node !== null);
      });
      const sidebarRow = `services-column:environment:${environment.id}`;
      const appsCell = `${appsRow}:cell`;
      for (const id of [appsCell, railRow]) {
        expect(textOf(screen, id), id).toContain('Degraded');
      }
      // The column places the status outside the row's press target beside the menu.
      expect(textOf(screen, `${sidebarRow}:end`)).toContain('Degraded');
      for (const id of [appsCell, railRow, sidebarRow]) {
        expect(textOf(screen, id), id).toContain('web stopped');
        expect(textOf(screen, id), id).not.toContain('HTTP · another port');
      }
      expect(textOf(screen, 'project-deployments.rail.row.other-environment')).not.toContain('web stopped');
      expect(calls).toEqual([undefined]);
    } finally {
      controller.retire();
    }
  });

  it('groups one page under each Project’s admitted name, keeps unavailable names in one last group, and opens a row on its Project’s page', async () => {
    const { controller } = controllerFor(() =>
      page([
        environment('env-shop-staging', 'source-shop', 'Staging', { projectSourceName: 'storefront', liveVersionTitle: 'feat(cart): keep the cart after sign-in' }),
        environment('env-hidden-name', 'source-gone', 'Demo', { projectSourceName: null }),
        environment('env-api-production', 'source-api', 'Production API', { projectSourceName: 'payments-api' }),
        environment('env-shop-production', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
      ]),
    );
    const screen = await render(controller, 'all-deployments');
    // The bands (membership, order, the unnamed last) are deploymentEnvironmentBands' and its own test; the page
    // draws every row of the page.
    const text = screen.getTextContent();
    for (const id of ['env-shop-staging', 'env-hidden-name', 'env-api-production', 'env-shop-production']) {
      expect(screen.findByTestId(`all-deployments.row.${id}`)).not.toBeNull();
    }
    expect(text).toContain('feat(cart): keep the cart after sign-in');
    await screen.pressByTestIdAsync('all-deployments.row.env-api-production');
    expect(routerMock.spies.push).toHaveBeenCalledWith({
      pathname: '/deployments/[projectSourceId]',
      params: { projectSourceId: 'source-api', serverId: 'home', deploymentEnvironment: 'env-api-production' },
    });
    controller.retire();
  });

  it('offers a row\'s ⋯ menu that opens that Environment\'s Variables (lab Reach "Apps row ⋯ → Variables")', async () => {
    const { controller } = controllerFor(() =>
      page([environment('env-api-production', 'source-api', 'Production API', { projectSourceName: 'payments-api' })]));
    const screen = await render(controller, 'all-deployments.row.env-api-production');
    const { ContextMenu } = await import('@happier-dev/plugin-ui');
    const row = screen.findAll((node) => node.props.testID === 'all-deployments.row.env-api-production'
      && Array.isArray(node.props.secondaryActions))[0];
    expect(row).toBeDefined();
    const pressable = screen.findByTestId('all-deployments.row.env-api-production');
    expect(pressable).not.toBeNull();
    // Never nest interactive button triggers (ContextMenu or button-role children) inside the row button.
    expect(pressable!.findAllByType(ContextMenu)).toHaveLength(0);
    expect(pressable!.findAll((node) => node !== pressable && node.props.accessibilityRole === 'button')).toHaveLength(0);
    routerMock.spies.push.mockClear();
    await act(async () => { row!.findByType(ContextMenu).props.onSelect('variables'); });
    expect(routerMock.spies.push).toHaveBeenCalledWith({
      pathname: '/deployments/[projectSourceId]',
      params: { projectSourceId: 'source-api', serverId: 'home', deploymentEnvironment: 'env-api-production', deploymentTab: 'variables' },
    });
    controller.retire();
  });

  it('says on line 2 the commit subject of the latest deploy and who asked for it (lab envRow)', async () => {
    const { createDeploymentReceiptHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const shipped = { ...environment('env-shop', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
      currentDeployment: { ...createDeploymentReceiptHeaderV1({ id: 'receipt-1', environmentId: 'env-shop', state: 'succeeded' }),
        title: 'Deploy main', commitSubject: 'fix(invoices): round VAT per line' } };
    const { controller } = controllerFor(() => page([shipped]));
    const screen = await render(controller, 'all-deployments.row.env-shop');
    const text = screen.findByTestId('all-deployments.row.env-shop:cell')!.findAll(() => true)
      .map((node) => node.props.children).filter((child): child is string => typeof child === 'string').join(' ');
    expect(text).toContain('fix(invoices): round VAT per line');
    expect(text).not.toContain('Deploy main');
    controller.retire();
  });

  it('says its count is at least this page\'s when more pages continue (the read reports no Account total)', async () => {
    const { controller } = controllerFor((cursor) => cursor
      ? page([environment('env-later', 'source-later', 'Later', { projectSourceName: 'later' })])
      : page([environment('env-shop', 'source-shop', 'Production', { projectSourceName: 'storefront' })], { nextCursor: 'env-later' }));
    const screen = await render(controller, 'all-deployments');
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findHostByTestId('all-deployments.header:count'), (node) => node !== null);
    });
    expect(screen.getTextContent()).toContain('1+ environments in 1+ projects');
    controller.retire();
  });

  it('shares one cold Apps read with the column and requests the total on the visible continuation', async () => {
    const calls: { cursor: string | undefined; counted: boolean }[] = [];
    const first = page([environment('env-shop', 'source-shop', 'Production', { projectSourceName: 'storefront' })], { nextCursor: 'env-later' });
    const later = page([environment('env-later', 'source-later', 'Later', { projectSourceName: 'later' })], { nextCursor: 'env-oldest' });
    const oldest = page([environment('env-oldest', 'source-oldest', 'Oldest')]);
    const { controller } = controllerFor(() => first, {
      listEnvironments: async (_scope, query) => {
        calls.push({ cursor: query?.cursor, counted: query?.includeTotal === true });
        const result = query?.cursor === 'env-later' ? later : query?.cursor === 'env-oldest' ? oldest : first;
        return query?.includeTotal && result.ok ? { ...result, value: { ...result.value, totalCount: 2417 } } : result;
      },
    });
    function ColumnBorrower() {
      useDeploymentCollection(controller, shown);
      return null;
    }
    const screen = await renderScreen(<><ColumnBorrower /><Page controller={controller} /></>);
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('all-deployments.row.env-shop'), (node) => node !== null);
    });
    expect(calls).toEqual([{ cursor: undefined, counted: false }]);
    expect(screen.getTextContent()).toContain('1+ environments in 1+ projects');
    await screen.pressByTestIdAsync('all-deployments.paging.older');
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('all-deployments.row.env-later'), (node) => node !== null);
    });
    expect(screen.getTextContent()).toContain('2417');
    expect(calls).toEqual([
      { cursor: undefined, counted: false },
      { cursor: 'env-later', counted: true },
    ]);
    await act(async () => { await controller.refreshDemanded(); });
    expect(calls.filter((call) => call.counted)).toEqual([{ cursor: 'env-later', counted: true }]);
    expect(screen.getTextContent()).toContain('1+ environments in 1+ projects');
    await screen.pressByTestIdAsync('all-deployments.paging.older');
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('all-deployments.row.env-oldest'), (node) => node !== null);
    });
    expect(calls.at(-1)).toEqual({ cursor: 'env-oldest', counted: false });
    expect(calls.filter((call) => call.counted)).toHaveLength(1);
    controller.retire();
  });

  it('counts the search results instead of the unfiltered Account, and restores the total when cleared', async () => {
    const { t } = await import('@/text');
    const items = [environment('env-shop', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
      environment('env-api', 'source-api', 'API', { projectSourceName: 'payments' })];
    const { controller } = controllerFor(() => page(items, { nextCursor: 'later' }), {
      listEnvironments: async (_scope, query) => ({ ok: true, value: {
        items, nextCursor: query?.cursor ? null : 'later', ...(query?.includeTotal ? { totalCount: 2417 } : {}),
      } }),
    });
    try {
      const screen = await render(controller, 'all-deployments');
      await screen.pressByTestIdAsync('all-deployments.paging.older');
      await act(async () => {
        await waitForTestEvent(screen.subscribe, () => screen.getTextContent().includes('2417'), (found) => found);
      });
      const head = () => screen.root.findAll((node) => node.props.testID === 'all-deployments.header' && 'search' in node.props)[0]!;
      await act(async () => { head().props.search.onChangeText('payments'); });
      expect(screen.findByTestId('all-deployments.row.env-shop')).toBeNull();
      expect(screen.findByTestId('all-deployments.row.env-api')).not.toBeNull();
      expect(head().props.count).toContain(t('projects.deployments.services.countEnvironmentsAtLeast', { environments: 1, projects: 1 }));
      expect(head().props.count).not.toContain(t('projects.deployments.services.countEnvironmentsTotal', { count: 2417 }));
      await act(async () => { head().props.search.onChangeText(''); });
      expect(head().props.count).toContain(t('projects.deployments.services.countEnvironmentsTotal', { count: 2417 }));
    } finally { controller.retire(); }
  });

  it('keeps a page that hides every row it read leading on, instead of calling the Account empty', async () => {
    const { controller, calls } = controllerFor((cursor) =>
      cursor
        ? page([environment('env-shop-staging', 'source-shop', 'Staging')])
        : page([], { nextCursor: 'env-hidden', coverage: 'partial' }),
    );
    const screen = await render(controller, 'all-deployments.pageEmpty');
    expect(screen.findByTestId('all-deployments.empty')).toBeNull();
    await screen.pressByTestIdAsync('all-deployments.paging.older');
    await act(async () => {
      await waitForTestEvent(
        screen.subscribe,
        () => screen.findByTestId('all-deployments.row.env-shop-staging'),
        (node) => node !== null,
      );
    });
    expect(calls).toEqual([undefined, 'env-hidden']);
    controller.retire();
  });

  it('says an empty Account is empty only when no page continues', async () => {
    const { controller } = controllerFor(() => page([]));
    const screen = await render(controller, 'all-deployments.empty');
    expect(screen.findByTestId('all-deployments.paging.older')).toBeNull();
    expect(screen.findByTestId('services.views')).not.toBeNull();
    controller.retire();
  });

  it('leads an empty Account into Deploy an app, the one flow every entry opens (lab svcEmpty → f1src)', async () => {
    phoneWindow.on = true;
    const { controller } = controllerFor(() => page([]));
    const screen = await render(controller, 'all-deployments.empty');
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show');
    routerMock.spies.push.mockClear();
    try {
      await screen.pressByTestIdAsync('all-deployments.empty.deployApp');
      // One flow everywhere (lab f1src / f1srcp): a dialog over the page, a sheet over it on a phone; no page push.
      expect(show).toHaveBeenCalledWith(expect.objectContaining({
        chrome: expect.objectContaining({ testID: 'newApp.dialog', phonePresentation: 'sheet' }),
      }));
      expect(routerMock.spies.push).not.toHaveBeenCalled();
    } finally { show.mockRestore(); }
    controller.retire();
  });

  it('clears the empty page’s creation entrances when the Account disables Deployments', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const features = storage.getState().settings.featureToggles;
    const setEnabled = async (enabled: boolean) => {
      await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...features, deployments: enabled } }); });
    };
    const { controller } = controllerFor(() => page([]));
    await setEnabled(true);
    const screen = await render(controller, 'all-deployments.empty');
    try {
      expect(screen.findByTestId('all-deployments.empty.deployApp')).not.toBeNull();
      await setEnabled(false);
      expect(screen.findByTestId('all-deployments.empty.deployApp')).toBeNull();
      expect(screen.findByTestId('services.views')).not.toBeNull();
      await setEnabled(true);
      expect(screen.findByTestId('all-deployments.empty.deployApp')).not.toBeNull();
    } finally {
      await screen.unmount();
      await act(async () => { storage.getState().applySettingsLocal({ featureToggles: features }); });
      controller.retire();
    }
  });

  it('tells withdrawn access, which Retry cannot change, from a Home that is not answering', async () => {
    const denied = controllerFor(() => ({
      ok: false,
      failure: { code: 'access_denied', retryable: false },
    }));
    const deniedScreen = await render(
      denied.controller,
      'all-deployments.denied',
    );
    expect(deniedScreen.getTextContent()).not.toContain('Retry');
    denied.controller.retire();
    standardCleanup();

    let answering = false;
    const offline = controllerFor(() =>
      answering
        ? page([environment('env-shop-staging', 'source-shop', 'Staging')])
        : { ok: false, failure: { code: 'home_unreachable', retryable: true } },
    );
    const screen = await render(offline.controller, 'all-deployments.error');
    answering = true;
    await screen.pressByTestIdAsync('all-deployments.retry');
    await act(async () => {
      await waitForTestEvent(
        screen.subscribe,
        () => screen.findByTestId('all-deployments.row.env-shop-staging'),
        (node) => node !== null,
      );
    });
    offline.controller.retire();
  });

  it('bands a one-Environment Project like any other and never repeats its name as what is live (R2-D9)', async () => {
    const { controller } = controllerFor(() =>
      page([
        environment('env-maria', 'source-maria', 'maria-db', { projectSourceName: 'maria-db', liveVersionTitle: 'maria-db' }),
        environment('env-pgb', 'source-pgb', 'pgbouncer', { projectSourceName: 'pgbouncer' }),
        environment('env-shop-staging', 'source-shop', 'Staging', { projectSourceName: 'storefront' }),
        environment('env-redis', 'source-redis', 'redis-cache', { projectSourceName: 'redis-cache' }),
      ]),
    );
    const screen = await render(controller, 'all-deployments');
    // A band title may be drawn in more than one text run (it middle-ellipsizes), so compare without spaces.
    const text = screen.getTextContent().replace(/\s/g, '');
    // The flat row names "{project} · {environment}": one shared name is said once, and what is live never repeats it.
    expect(text.split('maria-db').length - 1).toBe(1);
    expect(text.split('pgbouncer').length - 1).toBe(1);
    expect(text.indexOf('maria-db')).toBeLessThan(text.indexOf('pgbouncer'));
    controller.retire();
  });

  it('says which version is live beside when it was deployed (lab envRow "ver · age", owner D4)', async () => {
    const { createDeploymentReceiptHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { deploymentRevisionLabelV1 } = await import('@happier-dev/deployments');
    const source = { kind: 'repository' as const, sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' };
    const deployed = {
      environment: createDeploymentEnvironmentHeaderV1({ id: 'env-shop', projectSourceId: 'source-shop' }),
      title: 'Production', projectSourceName: 'storefront',
      currentDeployment: { ...createDeploymentReceiptHeaderV1({ id: 'receipt-1', environmentId: 'env-shop', state: 'succeeded' }), source },
    };
    const { controller } = controllerFor(() => page([deployed]));
    const screen = await render(controller, 'all-deployments.row.env-shop:column:lastDeploy');
    const cell = screen.findByTestId('all-deployments.row.env-shop:column:lastDeploy')!.findAll(() => true)
      .map((node) => node.props.children).filter((child): child is string => typeof child === 'string').join(' ');
    expect(cell).toContain(deploymentRevisionLabelV1(source));
    controller.retire();
  });

  it('says Last deploy from the latest deploy itself, never from the Environment\'s own updates (QA-WAVE-1115)', async () => {
    const { createDeploymentReceiptHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const now = Date.now();
    const twoDaysAgo = now - 2 * 24 * 60 * 60 * 1000;
    const threeHoursAgo = now - 3 * 60 * 60 * 1000;
    const neverDeployed = {
      environment: createDeploymentEnvironmentHeaderV1({ id: 'env-new', projectSourceId: 'source-new', updatedAtMs: twoDaysAgo }),
      title: 'QA local fixture', projectSourceName: 'qa', currentDeployment: null,
    };
    const deployed = {
      environment: createDeploymentEnvironmentHeaderV1({ id: 'env-shop', projectSourceId: 'source-shop', updatedAtMs: twoDaysAgo }),
      title: 'Production', projectSourceName: 'storefront',
      currentDeployment: createDeploymentReceiptHeaderV1({ id: 'receipt-1', environmentId: 'env-shop', state: 'succeeded',
        requestedAtMs: threeHoursAgo - 60_000, startedAtMs: threeHoursAgo - 30_000, settledAtMs: threeHoursAgo }),
    };
    const { controller } = controllerFor(() => page([neverDeployed, deployed]));
    const screen = await render(controller, 'all-deployments.row.env-new:column:lastDeploy');
    const cell = (id: string) => screen.findByTestId(`all-deployments.row.${id}:column:lastDeploy`)!.findAll(() => true)
      .map((node) => node.props.children).filter((child): child is string => typeof child === 'string').join(' ');
    // Nothing was ever deployed: no age at all (the Environment's edits are not deploys).
    expect(cell('env-new')).not.toMatch(/\d/);
    // A deployed Environment says when its latest deploy settled, not when the Environment last changed.
    expect(cell('env-shop')).toMatch(/3/);
    expect(cell('env-shop')).not.toMatch(/2\s*d/);
    // State says the latest deploy's own word for every deployed row (a settled one quietly); never deployed has none.
    const { t } = await import('@/text');
    const state = (id: string) => screen.findByTestId(`all-deployments.row.${id}:column:state`)!.findAll(() => true)
      .map((node) => node.props.children).filter((child): child is string => typeof child === 'string').join(' ');
    expect(state('env-shop')).toContain(t('projects.deployments.stateSucceeded'));
    expect(state('env-new')).not.toContain(t('projects.deployments.stateSucceeded'));
    controller.retire();
  });

  it('renders a declared Services column before an Account is available to read its values', async () => {
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui/declarationProjection');
    const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
    const { definePlugin } = await import('@happier-dev/plugin-sdk');
    const pluginId = 'com.acme.observability';
    const manifest = PluginManifestV2Schema.parse(definePlugin({ id: pluginId, version: '1.0.0',
      ui: { listExtensions: { traffic: { entity: 'service', filterFields: [{
        id: 'traffic', title: 'Traffic', source: { resource: 'traffic' },
        value: { kind: 'number', unit: '{request}' }, column: { title: 'Traffic', priority: 10 },
      }] } } },
    }).manifest);
    const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), undefined, {
      id: pluginId, displayName: 'Observability', version: '1.0.0', enabled: true,
      source: { kind: 'bundled', locator: pluginId } });
    const { controller } = controllerFor(() => page([environment('env-shop', 'source-shop', 'Production')]));
    try {
      const screen = await renderScreen(<AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: projection, accountLifetime: null, pluginBrowserProjection: null,
        phase: 'current', interactionEnabled: false, serverId: 'home', machineId: null, platform: 'web',
        clientExecutableActivation: { status: 'ready' }, reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
      }}><Page controller={controller} /></AppShellPluginUiProjectionValueProvider>);
      await act(async () => {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('all-deployments.row.env-shop'), node => node !== null);
      });
      expect(screen.findByTestId(`all-deployments.row.env-shop:column:${pluginId}/traffic`)).not.toBeNull();
    } finally {
      controller.retire();
    }
  });

  it('says a row’s status in one short line on a phone, leaving its Machine to the Environment', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { createDeploymentReceiptHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    // The active Home's Machine inventory, as discovery publishes it.
    storage.getState().applyMachines([createMachineFixture({
      id: 'machine-a', installationId: 'installation-a', metadata: createMachineMetadataFixture({ displayName: 'Studio' }),
    })], true);
    const failed = {
      environment: createDeploymentEnvironmentHeaderV1({ id: 'env-failed', projectSourceId: 'source-shop' }),
      runtimeTargetLink: createDeploymentTargetLinkHeaderV1({ environmentId: 'env-failed', activeDeploymentId: undefined }),
      title: 'Staging', projectSourceName: 'storefront',
      currentDeployment: createDeploymentReceiptHeaderV1({ id: 'receipt-failed', environmentId: 'env-failed', state: 'failed' }),
    };
    const wide = controllerFor(() => page([failed]));
    const wideScreen = await render(wide.controller, 'all-deployments.row.env-failed');
    const wideText = wideScreen.findByTestId('all-deployments.row.env-failed:cell')!.findAll(() => true)
      .map(node => node.props.children).filter((child): child is string => typeof child === 'string').join(' ');
    // Wide rows say the status and the Machine in their own columns.
    expect(wideScreen.findByTestId('all-deployments.row.env-failed:column:state')).not.toBeNull();
    expect(wideScreen.findByTestId('all-deployments.row.env-failed:column:runsOn')).not.toBeNull();
    expect(wideText).toContain('Studio');
    wide.controller.retire();
    standardCleanup();

    phoneWindow.on = true;
    const phone = controllerFor(() => page([failed]));
    const phoneScreen = await render(phone.controller, 'all-deployments.row.env-failed');
    const phoneText = phoneScreen.findByTestId('all-deployments.row.env-failed:cell')!.findAll(() => true)
      .map(node => node.props.children).filter((child): child is string => typeof child === 'string').join(' ');
    // A phone row keeps the status (the fold of its columns at a measured narrow width is the Collection's own test).
    expect(phoneText).toContain('Failed');
    expect(wideText).toContain('Failed');
    phone.controller.retire();
  });

  it('keeps the last row clear of the phone floating tab bar', async () => {
    const { SessionCockpitChromeRegistryProvider, useSessionCockpitBottomChromeHeightSetter } =
      await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
    const floatingTabBarHeight = 83;
    function FloatingTabBar() {
      const setHeight = useSessionCockpitBottomChromeHeightSetter();
      React.useEffect(() => setHeight(floatingTabBarHeight), [setHeight]);
      return null;
    }
    const { controller } = controllerFor(() => page([environment('env-shop-staging', 'source-shop', 'Staging', { projectSourceName: 'storefront' })]));
    const screen = await renderScreen(
      <SessionCockpitChromeRegistryProvider>
        <FloatingTabBar />
        <Page controller={controller} />
      </SessionCockpitChromeRegistryProvider>,
    );
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('all-deployments.row.env-shop-staging'), (node) => node !== null);
    });
    const { StyleSheet } = await import('react-native');
    const scroller = screen.findAll((node) => node.props.contentContainerStyle !== undefined)[0]!;
    const { paddingBottom } = StyleSheet.flatten(scroller.props.contentContainerStyle) as { paddingBottom?: number };
    expect(paddingBottom).toBeGreaterThanOrEqual(floatingTabBarHeight);
    controller.retire();
  });

  it('renders flat "{project} · {environment}" rows with no column header row, deploying step dots + caption, and non-shrinking state cell (Fix 11)', async () => {
    const { createDeploymentReceiptHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const deploying = {
      ...environment('env-shop-prod', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
      currentDeployment: {
        ...createDeploymentReceiptHeaderV1({ id: 'receipt-run', environmentId: 'env-shop-prod', state: 'running' }),
        actor: { actorKind: 'person' as const, accountId: 'account-owner' },
        steps: [
          { id: 'sync', label: 'Sync', state: 'succeeded' as const, durationMs: 4_000 },
          { id: 'build', label: 'Build', state: 'running' as const, durationMs: 52_000 },
          { id: 'migrate', label: 'Migrate', state: 'pending' as const },
          { id: 'rollout', label: 'Roll out', state: 'pending' as const },
          { id: 'route', label: 'Route', state: 'pending' as const },
        ],
      },
    };
    const deployed = {
      ...environment('env-docs', 'source-docs', 'Docs site', { projectSourceName: 'docs-site', liveVersionTitle: 'docs: deploy guide' }),
      currentDeployment: createDeploymentReceiptHeaderV1({ id: 'receipt-done', environmentId: 'env-docs', state: 'succeeded' }),
    };
    const { controller } = controllerFor(() => page([deploying, deployed]));
    const viewerLifetime = {
      scope: { serverId: 'home', accountId: 'account-owner' },
      isCurrent: () => false,
      onRetire: () => ({ dispose() {} }),
    };
    function PageWithViewer() {
      const read = useDeploymentCollection(controller, shown);
      return <AllDeploymentsView read={read} serverId="home" lifetime={viewerLifetime} controller={controller} demand={shown} />;
    }
    const screen = await renderScreen(<PageWithViewer />);
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('all-deployments.row.env-shop-prod'), (node) => node !== null);
    });
    // No column header row ("Environment / Last deploy / State").
    expect(screen.findByTestId('all-deployments.table:sheet-header')).toBeNull();
    const rowText = screen.findByTestId('all-deployments.row.env-shop-prod:cell')!.findAll(() => true)
      .map((node) => node.props.children).filter((child): child is string => typeof child === 'string').join(' ');
    expect(screen.getTextContent()).toContain('storefront · Production');
    expect(rowText).toContain('Build · 0:52 · started by you');
    // All 5 step dots rendered in lastDeploy column with valid resolved background colors (including pending dots).
    const { StyleSheet } = await import('react-native');
    const stepDots = screen.findByTestId('all-deployments.row.env-shop-prod.steps');
    expect(stepDots).not.toBeNull();
    const dotNodes = stepDots!.children.filter((child): child is Exclude<typeof child, string> => typeof child !== 'string');
    expect(dotNodes).toHaveLength(5);
    for (const dot of dotNodes) {
      const dotStyle = StyleSheet.flatten(dot.props.style) as { backgroundColor?: unknown };
      expect(typeof dotStyle.backgroundColor).toBe('string');
      expect((dotStyle.backgroundColor as string).length).toBeGreaterThan(0);
    }
    // Flat sheet uses valid theme surface and border tokens (never undefined/object that falls back to black border).
    const sheet = screen.findByTestId('all-deployments.table');
    expect(sheet).not.toBeNull();
    const paintedSheet = sheet!.findAll((node) => {
      const style = StyleSheet.flatten(node.props.style) as { backgroundColor?: unknown; borderColor?: unknown } | undefined;
      return typeof style?.backgroundColor === 'string' && typeof style.borderColor === 'string';
    });
    expect(paintedSheet.some(node => node.findAll(child => child.props.testID === 'all-deployments.row.env-shop-prod').length > 0)).toBe(true);
    // State cell has flexShrink: 0 so "Deployed" never clips.
    const stateCell = screen.findByTestId('all-deployments.row.env-docs:column:state');
    expect(stateCell).not.toBeNull();
    const flatStyle = StyleSheet.flatten(stateCell!.props.style) as { flexShrink?: number };
    expect(flatStyle.flexShrink).toBe(0);
    controller.retire();
  });

  it('keeps Columns available when the Apps list folds inside a narrow desktop pane', async () => {
    const { controller } = controllerFor(() => page([
      environment('env-shop-production', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
    ]));
    const screen = await render(controller, 'all-deployments.row.env-shop-production');
    try {
      const layout = { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 640 } } };
      await act(async () => { screen.findHostByTestId('all-deployments.table:stage')!.props.onLayout(layout); });
      expect(screen.findByTestId('all-deployments.row.env-shop-production:column:lastDeploy')).toBeNull();
      await screen.pressByTestIdAsync('all-deployments.columns');
      expect(screen.getTextContent()).toContain(t('collectionColumns.tooNarrow'));
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('keeps the fitted State column and its row actions in a 500 px desktop pane without a column heading', async () => {
    const { controller } = controllerFor(() => page([
      environment('env-shop-production', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
    ]));
    const screen = await render(controller, 'all-deployments.row.env-shop-production');
    try {
      const stage = screen.findHostByTestId('all-deployments.table:stage')!;
      await act(async () => { stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 500, height: 640 } } }); });
      expect(screen.findByTestId('all-deployments.table:sheet-header')).toBeNull();
      await screen.pressByTestIdAsync('all-deployments.columns');
      const state = screen.findByTestId('all-deployments.columns.column:state')!;
      const lastDeploy = screen.findByTestId('all-deployments.columns.column:lastDeploy')!;
      const explainsWidth = (node: typeof state) => node.findAll(child => child.props.children === t('collectionColumns.tooNarrow')).length > 0;
      expect(explainsWidth(state)).toBe(false);
      expect(explainsWidth(lastDeploy)).toBe(true);
      const { ContextMenu } = await import('@happier-dev/plugin-ui');
      const row = screen.findAll((node) => node.props.testID === 'all-deployments.row.env-shop-production'
        && Array.isArray(node.props.secondaryActions))[0]!;
      expect(row.findByType(ContextMenu)).toBeDefined();
    } finally { await screen.unmount(); controller.retire(); }
  });
});

describe('Services (pfc-redesign svcApps · svcDb)', () => {
  it('settles a pending Databases read to unavailable and recovers to answered empty', async () => {
    type DataResult = Awaited<ReturnType<NonNullable<DeploymentReadTransportV1['listDataServicePage']>>>;
    const pending = createDeferred<DataResult>();
    let recovered = false;
    const { controller } = controllerFor(() => page([]), {
      listDataServicePage: async () => recovered
        ? { ok: true, value: { nextCursor: null, items: [] } } : pending.promise,
    });
    const screen = await renderScreen(<Page controller={controller} view="databases" />);
    try {
      expect(screen.findByTestId('services.databases.loading')).not.toBeNull();
      expect(screen.findByTestId('services.databases.empty')).toBeNull();
      await act(async () => {
        pending.resolve({ ok: false, failure: { code: 'machine_offline', retryable: true } });
      });
      await vi.waitFor(() => expect(screen.findByTestId('services.databases.error')).not.toBeNull());
      expect(screen.findByTestId('services.databases.loading')).toBeNull();
      expect(screen.findByTestId('services.databases.empty')).toBeNull();
      recovered = true;
      await act(async () => { await controller.refreshDemanded(); });
      await vi.waitFor(() => expect(screen.findByTestId('services.databases.empty')).not.toBeNull());
      expect(screen.findByTestId('services.databases.loading')).toBeNull();
      expect(screen.findByTestId('services.databases.error')).toBeNull();
    } finally {
      pending.resolve({ ok: false, failure: { code: 'machine_offline', retryable: true } });
      controller.retire();
    }
  });
  it('leads from no databases to a new Environment that is saved without deploying, while Deployments is on', async () => {
    const { storage } = await import('@/sync/domains/state/storage');
    const features = storage.getState().settings.featureToggles;
    const { controller } = controllerFor(() => page([]), {
      listDataServicePage: async () => ({ ok: true, value: { nextCursor: null, items: [] } }),
    });
    const screen = await renderScreen(<Page controller={controller} view="databases" />);
    try {
      await vi.waitFor(() => expect(screen.findByTestId('services.databases.empty')).not.toBeNull());
      await screen.pressByTestIdAsync('services.databases.empty.newEnvironment');
      expect(routerMock.spies.push.mock.lastCall?.[0]).toBe('/deployments/new?serverId=home&newDefinition=compose');
      await act(async () => { storage.getState().applySettingsLocal({ featureToggles: { ...features, deployments: false } }); });
      expect(screen.findByTestId('services.databases.empty')).not.toBeNull();
      expect(screen.findByTestId('services.databases.empty.newEnvironment')).toBeNull();
    } finally {
      await screen.unmount();
      await act(async () => { storage.getState().applySettingsLocal({ featureToggles: features }); });
      controller.retire();
    }
  });
  it('clears the Databases heading count when a definitive refusal drops populated rows', async () => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const shop = createDeploymentEnvironmentHeaderV1({ id: 'env-shop', projectSourceId: 'source-shop' });
    const original = createDeploymentEnvironmentDetailV1().content;
    const content = { ...original, template: { ...original.template!, data: [{ service: 'shop-db', engine: 'postgres' as const }] } };
    let failure: null | 'machine_offline' | 'deployment_access_denied' = null;
    const { controller } = controllerFor(() => page([]), {
      listDataServicePage: async () => failure
        ? { ok: false, failure: { code: failure, retryable: failure === 'machine_offline' } }
        : { ok: true, value: { nextCursor: null, items: [{ environment: shop, content, title: 'Production' }] } },
    });
    const screen = await renderScreen(<Page controller={controller} view="databases" />);
    const count = t('projects.deployments.services.countDatabases', { count: 1 });
    try {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(count));
      failure = 'machine_offline';
      await act(async () => { await controller.refreshDemanded(); });
      expect(screen.getTextContent()).toContain(count);
      failure = 'deployment_access_denied';
      await act(async () => { await controller.refreshDemanded(); });
      await vi.waitFor(() => expect(screen.findHostByTestId('services.databases.error')).not.toBeNull());
      expect(screen.getTextContent()).not.toContain(count);
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('moves past a page of Environments without databases to the page that has them (the read pages every Environment)', async () => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const bare = createDeploymentEnvironmentHeaderV1({ id: 'env-bare', projectSourceId: 'source-bare' });
    const shop = createDeploymentEnvironmentHeaderV1({ id: 'env-shop', projectSourceId: 'source-shop' });
    const content = createDeploymentEnvironmentDetailV1().content;
    // What makes an Environment one the Databases page lists: its definition declares the data service.
    const holding = { ...content, template: { ...content.template!, data: [{ service: 'shop-db', engine: 'postgres' as const }] } };
    const cursors: (string | undefined)[] = [];
    const { controller } = controllerFor(() => page([environment('env-shop', 'source-shop', 'Production')]), {
      listDataServicePage: async (_scope, query) => {
        cursors.push(query.cursor);
        return query.cursor === undefined
          ? { ok: true, value: { nextCursor: 'older', items: [{ environment: bare, title: 'Demo', content, databaseSizes: [] }] } }
          : { ok: true, value: { nextCursor: null, items: [{ environment: shop, title: 'Production', content: holding, databaseSizes: [
            { service: 'shop-db', size: { status: 'available', bytes: 8_136_000, measurement: 'database_bytes', observedAtMs: 1 },
              growth: { status: 'unavailable', reason: 'no_previous_measurement' } }] }] } };
      },
    });
    const screen = await renderScreen(<Page controller={controller} view="databases" />);
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('services.databases.row.env-shop.shop-db'), (node) => node !== null);
    });
    expect(screen.findByTestId('services.databases.pageEmpty')).toBeNull();
    expect(cursors).toEqual([undefined, 'older']);
    controller.retire();
  });

  it.each(['by type', 'Databases tab'] as const)('opens a declared database without measurements in %s', async (surface) => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { ServicesColumnTypeSections } = await import('./ServicesColumnTypeSections');
    const { buildDeploymentEnvironmentHref, deploymentEnvironmentRoute } = await import('./deploymentNavigation');
    const shop = createDeploymentEnvironmentHeaderV1({ id: 'env-shop', projectSourceId: 'source-shop' });
    const base = createDeploymentEnvironmentDetailV1().content;
    const content = {
      ...base,
      definition: {
        kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`, profiles: [], services: [],
        document: 'services:\n  shop-db:\n    image: postgres:16\n',
      },
      template: { ...base.template!, data: [{ service: 'shop-db', engine: 'postgres' as const }] },
    };
    const navigate = vi.fn();
    let measured = false;
    const { controller } = controllerFor(() => page([]), {
      listDataServicePage: async (_scope, query) => ({ ok: true, value: { nextCursor: null, items: [{
        environment: shop, title: 'Production', content,
        ...(measured && query.operationalFacts !== false ? { databaseSizes: [{
          service: 'shop-db', size: { status: 'available', bytes: 1288490188, measurement: 'database_bytes', observedAtMs: 1 },
          growth: { status: 'unavailable', reason: 'no_previous_measurement' },
        }] } : {}),
      }] } }),
    });
    const byType = surface === 'by type';
    const row = byType ? 'services-column:database:env-shop/shop-db' : 'services.databases.row.env-shop.shop-db';
    const screen = await renderScreen(byType
      ? <ServicesColumnTypeSections controller={controller} demand={shown} scope={null} serverId="home" needle="" onNavigate={navigate} />
      : <Page controller={controller} view="databases" />);
    const target = { serverId: 'home', projectSourceId: 'source-shop', environmentId: 'env-shop', database: 'shop-db' };
    try {
      await vi.waitFor(() => expect(screen.findAllHostsByTestId(row)).toHaveLength(1));
      await screen.pressByTestIdAsync(row);
      if (byType) {
        expect(navigate).toHaveBeenCalledWith(buildDeploymentEnvironmentHref(target));
      } else {
        expect(routerMock.spies.push).toHaveBeenCalledWith(deploymentEnvironmentRoute(target));
        routerMock.spies.push.mockClear();
        measured = true;
        await act(async () => { await controller.refreshDemanded(); });
        await vi.waitFor(() => expect(screen.getTextContent()).toMatch(/1\.\d+ GB/));
        await screen.pressByTestIdAsync(row);
        expect(routerMock.spies.push).toHaveBeenCalledWith(deploymentEnvironmentRoute(target));
      }
    } finally { await screen.unmount(); controller.retire(); }
  });

  it.each(['by type', 'Databases tab'] as const)('lists databases declared in raw Compose in %s', async (surface) => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const { ServicesColumnTypeSections } = await import('./ServicesColumnTypeSections');
    const { buildDeploymentEnvironmentHref, deploymentEnvironmentRoute } = await import('./deploymentNavigation');
    const shop = createDeploymentEnvironmentHeaderV1({ id: 'env-shop', projectSourceId: 'source-shop' });
    const base = createDeploymentEnvironmentDetailV1().content;
    const content = {
      ...base,
      template: undefined,
      definition: {
        kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`, profiles: [], services: [],
        document: 'services:\n  shop-db:\n    image: postgres:16\n  cache:\n    image: redis:7\n  web:\n    image: shop/web:1\n',
      },
    };
    const byType = surface === 'by type';
    const rowId = (service: string) => byType ? `services-column:database:env-shop/${service}` : `services.databases.row.env-shop.${service}`;
    const navigate = vi.fn();
    let measured = false;
    const { controller } = controllerFor(() => page([]), {
      listDataServicePage: async (_scope, query) => ({ ok: true, value: { nextCursor: null, items: [{
        environment: shop, title: 'Production', content,
        ...(measured && query.operationalFacts !== false ? { databaseSizes: [{
          service: 'shop-db', size: { status: 'available', bytes: 1288490188, measurement: 'database_bytes', observedAtMs: 1 },
          growth: { status: 'unavailable', reason: 'no_previous_measurement' },
        }] } : {}),
      }] } }),
    });
    const screen = await renderScreen(byType
      ? <ServicesColumnTypeSections controller={controller} demand={shown} scope={null} serverId="home" needle="" onNavigate={navigate} />
      : <Page controller={controller} view="databases" />);
    const overview = { serverId: 'home', projectSourceId: 'source-shop', environmentId: 'env-shop' };
    try {
      await vi.waitFor(() => expect(screen.findByTestId(rowId('shop-db'))).not.toBeNull());
      expect(screen.findAllHostsByTestId(rowId('cache'))).toHaveLength(1);
      expect(screen.findByTestId(rowId('web'))).toBeNull();
      await screen.pressByTestIdAsync(rowId('shop-db'));
      if (byType) {
        expect(navigate).toHaveBeenCalledWith(buildDeploymentEnvironmentHref(overview));
      } else {
        expect(routerMock.spies.push).toHaveBeenCalledWith(deploymentEnvironmentRoute(overview));
        measured = true;
        await act(async () => { await controller.refreshDemanded(); });
        expect(screen.getTextContent()).toMatch(/1\.\d+ GB/);
        expect(screen.findAllHostsByTestId(rowId('shop-db'))).toHaveLength(1);
      }
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('names the page Services and, in its Databases view, lists each environment\'s databases with their measured size', async () => {
    const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
    const shop = createDeploymentEnvironmentHeaderV1({ id: 'env-shop', projectSourceId: 'source-shop' });
    const { controller } = controllerFor(() => page([environment('env-shop', 'source-shop', 'Production')]), {
      listDataServicePage: async () => ({ ok: true, value: { nextCursor: null, items: [{ environment: shop, title: 'Production',
        content: { ...createDeploymentEnvironmentDetailV1().content, template: { ...createDeploymentEnvironmentDetailV1().content.template!,
          data: [{ service: 'shop-db', engine: 'postgres' as const }, { service: 'cache', engine: 'redis' as const }] },
          // The Environment's backups copy one of its two databases.
          backup: { configRevision: 1, destinationRef: { pluginId: 'happier.backup.destinations', localId: 'open' }, occurrenceId: 'nightly',
            config: {}, credentialBindings: [], ownership: { environmentId: 'env-shop', prefix: '' }, retention: { kind: 'keepEverything' },
            sources: [{ kind: 'dump', sourceId: 'shop-db', service: 'shop-db', consistency: 'logical' }] } },
        databaseSizes: [
          { service: 'shop-db', size: { status: 'available', bytes: 1288490188, measurement: 'database_bytes', observedAtMs: 1 },
            growth: { status: 'unavailable', reason: 'no_previous_measurement' } },
          { service: 'cache', size: { status: 'unavailable', reason: 'unsupported_engine' },
            growth: { status: 'unavailable', reason: 'unsupported_engine' } },
        ] }] } }),
    });
    const screen = await renderScreen(<Page controller={controller} view="databases" />);
    await act(async () => {
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('services.databases.row.env-shop.shop-db'), (node) => node !== null);
    });
    const { t } = await import('@/text');
    expect(screen.getTextContent()).toContain(t('projects.deployments.services.title'));
    expect(screen.getTextContent()).toMatch(/1\.\d+ GB/);
    const backups = (service: string) => screen.findByTestId(`services.databases.row.env-shop.${service}:column:backups`)!
      .findAll(node => node.props.label === t('projects.deployments.notBackedUp')).length > 0;
    expect([backups('shop-db'), backups('cache')]).toEqual([false, true]);
    // A size the owner could not read says why, never a made-up figure (under its Size head, without saying "Size" again).
    expect(screen.getTextContent()).toContain(t('projects.deployments.services.sizeCellUnsupported'));
    // The Apps list is not drawn under the Databases view.
    expect(screen.findByTestId('all-deployments.row.env-shop')).toBeNull();
    controller.retire();
  });
  it.each(['populated', 'empty', 'unavailable'] as const)('reads Domains independently of the %s Apps inventory', async (apps) => {
    let reads = 0;
    const { controller } = controllerFor(() => apps === 'unavailable'
      ? { ok: false, failure: { code: 'home_unreachable', retryable: true } }
      : page(apps === 'empty' ? [] : [environment('env-shop', 'source-shop', 'Production')]), {
      listDomainPage: async () => { reads += 1; return { ok: true, value: { nextCursor: null, items: [] } }; },
    });
    const screen = await renderScreen(<Page controller={controller} view="domains" />);
    await vi.waitFor(() => expect(screen.findByTestId('services.domains.empty')).not.toBeNull());
    expect(reads).toBe(1);
    expect(screen.findByTestId('all-deployments.row.env-shop')).toBeNull();
    controller.retire();
  });
  it('pages Domains through the read owner instead of calling a continued Account empty', async () => {
    const cursors: (string | null | undefined)[] = [];
    const { controller } = controllerFor(() => page([]), {
      listDomainPage: async (_scope: unknown, input: { cursor?: string | null }) => {
        cursors.push(input.cursor);
        return { ok: true, value: { nextCursor: input.cursor ? null : 'domains-2', items: [] } };
      },
    });
    const screen = await renderScreen(<Page controller={controller} view="domains" />);
    await vi.waitFor(() => expect(screen.findByTestId('services.domains.paging.older')).not.toBeNull());
    expect(screen.findByTestId('services.domains.empty')).toBeNull();
    await screen.pressByTestIdAsync('services.domains.paging.older');
    await vi.waitFor(() => expect(screen.findByTestId('services.domains.paging.newer')).not.toBeNull());
    expect(cursors).toEqual([undefined, 'domains-2']);
    expect(screen.findByTestId('services.domains.paging.older')).toBeNull();
    controller.retire();
  });
  it('bands Domains by Project and names each address\'s Environment (lab svcDom, G5)', async () => {
    const accountDomain = (id: string, hostname: string, environmentId: string, projectSourceId: string,
      environmentTitle: string, projectSourceName: string | null): DeploymentAccountDomainReadItemV1 => ({
      domain: { v: 1, id, environmentId, targetLinkId: 'link', revision: 1, state: 'active', contentArtifactId: `c-${id}`,
        contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account-owner', createdAtMs: 1, updatedAtMs: 1 },
      title: hostname,
      content: { hostname, target: { service: 'web', containerPort: 3000 }, healthCheck: { path: '/', expectStatus: 200 } },
      environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, projectSourceId,
        runtimeTargetLinkId: id === 'd-old' ? undefined : 'link' }),
      environmentTitle, projectSourceName,
    });
    const { controller } = controllerFor(() => page([]), {
      listDomainPage: async () => ({ ok: true, value: { nextCursor: null, items: [
        accountDomain('d-shop', 'shop.example.com', 'env-shop', 'source-shop', 'Production', 'shop'),
        accountDomain('d-shop-staging', 'staging.shop.example.com', 'env-shop-staging', 'source-shop', 'Staging', 'shop'),
        accountDomain('d-old', 'old.example.com', 'env-old', 'source-old', 'Legacy', null),
      ] } }),
    });
    const screen = await renderScreen(<Page controller={controller} view="domains" />);
    await vi.waitFor(() => expect(screen.findByTestId('project-deployments.environment.domains.d-old')).not.toBeNull());
    const { t } = await import('@/text');
    const text = screen.getTextContent();
    // One band per Project, by the read's Source name; a result without one stands in the Apps view's last band.
    expect(text).toContain('shop');
    // A band title may be drawn in more than one text run (it middle-ellipsizes), so compare without spaces.
    expect(text.replace(/\s/g, '')).toContain(t('projects.deployments.allOtherProject').replace(/\s/g, ''));
    // The Environment column names where each address belongs.
    expect(text).toContain(t('projects.deployments.editors.domainColumnEnvironment'));
    expect(text).toContain('Staging');
    expect(text).toContain('Legacy');
    const state = (id: string) => screen.findHostByTestId(`project-deployments.environment.domains.${id}.state`)
      ?.children.filter(child => typeof child === 'string').join('');
    expect(state('d-shop')).toBe(t('projects.deployments.editors.domainServing'));
    expect(state('d-old')).toBe('Unattached');
    controller.retire();
  });

  it('highlights the Deploying row for f-e4 via context, renders 8px list status marks, and keeps ContextMenu as a sibling (Fix 10)', async () => {
    const { DeploymentEnvironmentHighlightedIdContext } = await import('./DeploymentEnvironmentRows');
    const { controller } = controllerFor(() => page([
      environment('env-shop-production', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
      environment('env-shop-staging', 'source-shop', 'Staging', { projectSourceName: 'storefront' }),
    ]));
    const screen = await renderScreen(
      <DeploymentEnvironmentHighlightedIdContext.Provider value="env-shop-production">
        <Page controller={controller} />
      </DeploymentEnvironmentHighlightedIdContext.Provider>,
    );
    try {
      await act(async () => {
        await waitForTestEvent(
          screen.subscribe,
          () => screen.findByTestId('all-deployments.row.env-shop-production.highlighted'),
          (node) => node !== null,
        );
      });
      expect(screen.findByTestId('all-deployments.row.env-shop-staging.highlighted')).toBeNull();
      const highlightedRow = screen.findByTestId('all-deployments.row.env-shop-production.highlighted')!;
      const highlightedStyle = [highlightedRow.props.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
      expect(highlightedStyle.some((part) => part.borderWidth === 1)).toBe(true);
      expect(screen.findByTestId('all-deployments.deployApp:header')).not.toBeNull();
      const { ContextMenu } = await import('@happier-dev/plugin-ui');
      const rowPressable = screen.findByTestId('all-deployments.row.env-shop-production')!;
      // The highlighted row's overflow is distinct from its primary press target.
      expect(rowPressable.findAllByType(ContextMenu)).toHaveLength(0);
      expect(highlightedRow.findByType(ContextMenu)).toBeDefined();
      // List state mark uses 8px StatusDot and 13px primary ink label.
      const stateMark = screen.findByTestId('all-deployments.row.env-shop-production.stateWord')!;
      expect(stateMark.findAll((node) => node.props?.size === 8).length).toBeGreaterThan(0);
      const labelNode = stateMark.findAll((node) => typeof node.props?.children === 'string')[0];
      const flatLabelStyle = [labelNode?.props?.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
      expect(flatLabelStyle.some((part) => part.fontSize === 13)).toBe(true);
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('uses a 16 px gutter, omits "All deployments ▾", and places status in its own column on 390 phone (R4 item 4)', async () => {
    phoneWindow.on = true;
    const { controller } = controllerFor(() => page([
      environment('env-shop-production', 'source-shop', 'Production', { projectSourceName: 'storefront' }),
    ]));
    const screen = await render(controller, 'all-deployments.row.env-shop-production');
    try {
      const stage = screen.findHostByTestId('all-deployments.table:stage')!;
      await act(async () => { stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 640 } } }); });
      const flatStyle = [stage.props.style].flat(Infinity).filter(Boolean) as Array<Record<string, unknown>>;
      expect(flatStyle.some((part) => part.marginHorizontal === 16)).toBe(true);
      expect(screen.findByTestId('services-page-space-title')).toBeNull();
      const state = screen.findByTestId('all-deployments.row.env-shop-production:column:state');
      expect(state?.findAll(node => node.props.testID === 'all-deployments.row.env-shop-production.stateWord').length).toBeGreaterThan(0);
      expect(screen.findAll(node => node.props.testID === 'all-deployments.row.env-shop-production'
        && Array.isArray(node.props.secondaryActions))).toHaveLength(0);
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('discloses the full deploy byline and wrapping check cause on a phone-width Apps row (AP4, CT21)', async () => {
    const { createDeploymentReceiptHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
    const { createDeploymentTargetLinkHeaderV1 } = await import('@happier-dev/deployments/testing/v1');
    const { projectDeploymentHealthAggregateV1 } = await import('@happier-dev/deployments');
    const { StyleSheet } = await import('react-native');
    phoneWindow.on = true;
    const env = createDeploymentEnvironmentHeaderV1({ id: 'env-harbor', projectSourceId: 'source-harbor' });
    const targetLink = createDeploymentTargetLinkHeaderV1({ environmentId: env.id });
    const member = targetLink.members[0]!;
    const healthAggregate = projectDeploymentHealthAggregateV1({
      environment: env,
      targetLink,
      observations: [{
        environmentId: env.id,
        targetLinkId: targetLink.id,
        targetLinkRevision: targetLink.revision,
        machineId: member.machineId,
        installationId: member.installationId,
        role: 'runtime',
        status: 'up',
        observedAtMs: 1000,
        source: { kind: 'privateProbe', fallbackDisabled: true },
      }],
      savedChecks: [{
        environmentId: env.id,
        sourceInstanceId: 'check-source',
        checkId: 'check-p95',
        automationId: 'auto-p95',
        triggerId: 'trig-p95',
        name: 'Harbor arrival p95',
        status: 'down',
      }],
    });
    const commitSubject = 'fix(arrivals): keep the latest harbor estimate visible after the carrier switches routes';
    const degraded = {
      environment: env,
      runtimeTargetLink: targetLink,
      title: 'Production',
      projectSourceName: 'Harbor Dispatch · Design Review',
      currentDeployment: {
        ...createDeploymentReceiptHeaderV1({ id: 'receipt-harbor', environmentId: env.id, state: 'succeeded' }),
        source: { kind: 'repository' as const, projectSourceId: env.projectSourceId, sourceRevision: 1, sha: 'c'.repeat(40) },
        commitSubject,
      },
      healthAggregate,
    };
    const { controller } = controllerFor(() => page([degraded]));
    const screen = await render(controller, 'all-deployments.row.env-harbor');
    try {
      const stage = screen.findHostByTestId('all-deployments.table:stage')!;
      await act(async () => { stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 640 } } }); });
      const causeNode = screen.findByTestId('all-deployments.row.env-harbor.cause');
      expect(causeNode).not.toBeNull();
      expect(causeNode!.props.numberOfLines).toBeGreaterThanOrEqual(2);
      const causeText = causeNode!.findAll(() => true)
        .map(node => node.props.children)
        .filter((child): child is string => typeof child === 'string')
        .join(' ');
      expect(causeText).toContain('Harbor arrival p95');
      // Cause wrapper spans the full byline width so it wraps onto its own line instead of sharing with deploy facts.
      const causeWrap = screen.findByTestId('all-deployments.row.env-harbor.causeWrap');
      expect(causeWrap).not.toBeNull();
      const wrapStyle = StyleSheet.flatten(causeWrap!.props.style) as { width?: unknown };
      expect(wrapStyle.width).toBe('100%');
      // State column still renders Degraded beside the row.
      expect(screen.findByTestId('all-deployments.row.env-harbor:column:state')).not.toBeNull();

      const bylineId = 'all-deployments.row.env-harbor.byline';
      const byline = screen.findHostByTestId(bylineId);
      expect(byline?.props.accessibilityLabel).toContain(commitSubject);
      // A narrow row cuts who and where first: the version is said whole or it says nothing.
      const { deploymentRevisionLabel } = await import('./deploymentPresentation');
      const version = deploymentRevisionLabel(degraded.currentDeployment.source);
      const versionText = byline!.findAll(node => typeof node.type === 'string' && typeof node.props.children === 'string'
        && node.props.children.includes(version))[0]!;
      expect(versionText.props.children).not.toContain(commitSubject);
      expect(StyleSheet.flatten(versionText.props.style)).toMatchObject({ flexShrink: 0 });
      const cause = screen.findHostByTestId('all-deployments.row.env-harbor.causeWrap');
      expect(cause?.props.accessibilityLabel).toContain('Harbor arrival p95');

      for (const [triggerId, text] of [[bylineId, commitSubject], ['all-deployments.row.env-harbor.causeWrap', 'Harbor arrival p95']] as const) {
        const trigger = screen.findHostByTestId(triggerId)!;
        await act(async () => { trigger.props.onPointerEnter({ nativeEvent: { pointerType: 'mouse' } }); });
        await vi.waitFor(() => {
          const disclosure = screen.findByTestId(`${triggerId}-tooltip`);
          expect(disclosure?.findAll((node) => typeof node.props.children === 'string'
            && node.props.children.includes(text)).length ?? 0).toBeGreaterThan(0);
        });
        await act(async () => { trigger.props.onPointerLeave(); });
      }
      expect(routerMock.spies.push).not.toHaveBeenCalled();
      await screen.pressByTestIdAsync(bylineId);
      const { deploymentEnvironmentRoute } = await import('./deploymentNavigation');
      expect(routerMock.spies.push).toHaveBeenCalledExactlyOnceWith(deploymentEnvironmentRoute({
        serverId: 'home', projectSourceId: env.projectSourceId, environmentId: env.id,
      }));
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });
});
