import * as React from 'react';
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  act,
  createMachineFixture,
  createMachineMetadataFixture,
  flushHookEffects,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { DeploymentTemplateV1Schema } from '@happier-dev/protocol/registries';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { readStoreMachineRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({});
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { NewAppScreen } = await import('./NewAppScreen');
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } =
  await import('@/dev/testkit/harness/machinePresence');
await import('@/sync/ops/actions/defaultActionExecutor');

const repositoryFor = (nameWithOwner: string) => ({
  provider: {
    id: 'happier.scm.forge.github/github',
    kind: 'github',
    displayName: 'GitHub',
    baseUrl: 'https://github.com',
  },
  repository: {
    nameWithOwner,
    cloneUrl: `https://github.com/${nameWithOwner}.git`,
    visibility: 'private',
  },
  protocol: 'https',
});

// The steps load on demand; their first cold load can outlast one test's wait.
beforeAll(async () => {
  await import('./NewAppDeploySteps');
}, 300_000);

describe('NewAppScreen cross-Home binding (PC-DEPLOY-PLATFORMS-1207 P60 R27)', () => {
  beforeEach(async () => {
    await homes.reset();
  });

  afterEach(() => {
    routerMock.resetParams();
    standardCleanup();
  });

  async function createTwoHomeFixture() {
    const activeServerId = await homes.addHome({
      name: 'Active Home',
      serverUrl: 'https://new-app-active-home.test',
      accountId: 'alice-active',
      serverIdentityId: `srv_${'a'.repeat(32)}`,
      currentAccount: true,
    });
    const secondaryServerId = await homes.addHome({
      name: 'Secondary Home',
      serverUrl: 'https://new-app-secondary-home.test',
      accountId: 'alice-secondary',
      serverIdentityId: `srv_${'b'.repeat(32)}`,
      currentAccount: false,
      active: false,
    });

    const activeAccount = await captureLazyActionAccountContext(activeServerId);
    const secondaryAccount = await captureLazyActionAccountContext(secondaryServerId);

    const activeSource = {
      id: 'source-active',
      revision: 1,
      name: 'active-app',
      repository: repositoryFor('acme/active-app'),
      defaultRef: 'main',
      audience: [],
      createdByAccountId: 'alice-active',
      owner: { kind: 'account', accountId: 'alice-active' },
    };
    const secondarySource = {
      id: 'source-secondary',
      revision: 1,
      name: 'secondary-app',
      repository: repositoryFor('acme/secondary-app'),
      defaultRef: 'main',
      audience: [],
      createdByAccountId: 'alice-secondary',
      owner: { kind: 'account', accountId: 'alice-secondary' },
    };

    homes.answer(activeServerId, 'GET /v1/projects/sources', {
      body: { ok: true, sources: [activeSource], coverage: { complete: true, nextCursor: null } },
    });
    homes.answer(activeServerId, 'GET /v1/projects/sources/source-active', {
      body: { ok: true, canManage: true, source: activeSource },
    });
    homes.answer(secondaryServerId, 'GET /v1/projects/sources', {
      body: { ok: true, sources: [secondarySource], coverage: { complete: true, nextCursor: null } },
    });
    homes.answer(secondaryServerId, 'GET /v1/projects/sources/source-secondary', {
      body: { ok: true, canManage: true, source: secondarySource },
    });

    await publishMachineInventoryForTest(activeAccount.accountLifetime.scope, [
      createMachineFixture({
        id: 'machine-active',
        installationId: 'inst-active',
        activeAt: Date.now(),
        metadata: createMachineMetadataFixture({ displayName: 'Active Box', host: 'active-box.local', homeDir: '/home/active', platform: 'linux' }),
      }),
    ]);
    await publishMachineInventoryForTest(secondaryAccount.accountLifetime.scope, [
      createMachineFixture({
        id: 'machine-secondary',
        installationId: 'inst-secondary',
        access: { custodian: { accountId: secondaryAccount.accountId, displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        activeAt: Date.now(),
        metadata: createMachineMetadataFixture({ displayName: 'Secondary Box', host: 'secondary-box.local', homeDir: '/home/secondary', platform: 'linux' }),
      }),
    ]);

    return {
      activeServerId,
      secondaryServerId,
      secondaryScopeServerId: secondaryAccount.accountLifetime.scope.serverId,
    };
  }

  async function installDistinctCatalogs(activeServerId: string, secondaryServerId: string) {
    const appTemplate = (title: string) =>
      DeploymentTemplateV1Schema.parse({
        schemaVersion: 1,
        title,
        description: `${title} description`,
        compose: {
          document: 'services:\n  web:\n    image: nginx:alpine\n',
          profiles: [],
          services: ['web'],
        },
        variables: [],
        generatedSecrets: [],
        domains: [
          {
            key: 'web',
            service: 'web',
            containerPort: 80,
            protocol: 'https',
            required: true,
            healthCheck: { path: '/', expectStatus: 200 },
          },
        ],
        volumes: [],
      });

    const installForHome = async (
      serverId: string,
      serverUrl: string,
      label: string,
      appId: string,
      appTitle: string,
      starterId: string,
      starterTitle: string,
    ) => {
      const appsUrl = `${serverUrl}/apps.json`;
      const startersUrl = `${serverUrl}/starters.json`;
      const appSourceId = deriveMarketplaceSourceId(appsUrl);
      const starterSourceId = deriveMarketplaceSourceId(startersUrl);
      const catalog = createPromptLibraryCatalogBoundary({
        records: [
          {
            key: 'registry-sources',
            value: {
              v: 2,
              sources: [
                {
                  id: appSourceId,
                  title: `${label} Apps`,
                  url: appsUrl,
                  format: 'happier-catalog',
                  kinds: ['app'],
                  enabled: true,
                  addedAt: 1,
                },
                {
                  id: starterSourceId,
                  title: `${label} Starters`,
                  url: startersUrl,
                  format: 'happier-catalog',
                  kinds: ['starter'],
                  enabled: true,
                  addedAt: 1,
                },
              ],
              disabledSourceIds: [],
            },
          },
        ],
      });
      for (const path of [
        '/v1/account/entity-rows/prompt-library',
        '/v1/account/entity-rows/prompt-library/registry-sources',
      ]) {
        homes.answer(serverId, path, {
          body: await (await catalog.handle(path))!.json(),
        });
      }
      homes.answer(serverId, '/apps.json', {
        body: {
          schemaVersion: 1,
          apps: [{ itemId: appId, app: appTemplate(appTitle) }],
        },
      });
      homes.answer(serverId, '/starters.json', {
        body: {
          schemaVersion: 1,
          starters: [
            {
              itemId: starterId,
              starter: {
                repository: `https://github.com/acme/${starterId}`,
                title: starterTitle,
                description: `${starterTitle} description`,
                tags: ['web'],
                buildGoal: `Build ${starterTitle}`,
                deploy: { framework: 'html', output: 'static' },
              },
            },
          ],
        },
      });
      return { appSourceId, starterSourceId };
    };

    const activeCatalog = await installForHome(
      activeServerId,
      'https://new-app-active-home.test',
      'Active',
      'active-only-app',
      'Active Only App',
      'active-only-starter',
      'Active Only Starter',
    );
    const secondaryCatalog = await installForHome(
      secondaryServerId,
      'https://new-app-secondary-home.test',
      'Secondary',
      'secondary-only-app',
      'Secondary Only App',
      'secondary-only-starter',
      'Secondary Only Starter',
    );
    return { activeCatalog, secondaryCatalog };
  }

  it('binds What (Sources) and Where (Machines + lifetime + Actions) to the explicit non-active Home when opened for a secondary Home machine', async () => {
    const { activeServerId, secondaryServerId } = await createTwoHomeFixture();
    const requestBaseline = homes.requests.length;

    const screen = await renderScreen(
      <NewAppScreen
        onClose={vi.fn()}
        machine={{ serverId: secondaryServerId, machineId: 'machine-secondary' }}
      />,
    );
    try {
      // What (Sources) must read from the secondary Home, never the active Home.
      await waitForHomeGovernance(() =>
        expect(
          screen.findByTestId('newApp.code:source-secondary'),
          'secondary Home repository Project is offered as Your code',
        ).toBeTruthy(),
      );
      expect(
        screen.findByTestId('newApp.code:source-active'),
        'active Home repository Project must not leak into a secondary Home New App entry',
      ).toBeNull();

      const startRequests = homes.requests.slice(requestBaseline);
      expect(
        startRequests.filter((r) => r.serverId === activeServerId && r.path.startsWith('/v1/projects/sources')),
        'active Home must receive zero Sources requests',
      ).toEqual([]);
      expect(
        startRequests.some((r) => r.serverId === secondaryServerId && r.path.startsWith('/v1/projects/sources')),
        'secondary Home must receive Sources request',
      ).toBe(true);

      // Continuing to Where must stay bound to the secondary Home lifetime and its preselected Machine.
      await screen.pressByTestIdAsync('newApp.code:source-secondary');
      await screen.pressByTestIdAsync('newApp.continue');
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('project-deployments.draft')).toBeTruthy(),
      );
      await waitForHomeGovernance(() =>
        expect(screen.getTextContent()).toContain('Secondary Box'),
      );
      await flushHookEffects({ cycles: 4 });

      const allRequests = homes.requests.slice(requestBaseline);
      expect(
        allRequests.filter((r) => r.serverId === activeServerId && r.path.startsWith('/v1/projects/sources')),
        'active Home must never receive Sources requests during What or Where',
      ).toEqual([]);
      expect(screen.getTextContent()).not.toContain('Active Box');
    } finally {
      await screen.unmount();
    }
  });

  it('binds What and Where to projectSourceServerId when opened for a Project on a non-active Home', async () => {
    const { activeServerId, secondaryServerId } = await createTwoHomeFixture();
    const requestBaseline = homes.requests.length;

    const screen = await renderScreen(
      <NewAppScreen
        onClose={vi.fn()}
        projectSourceId="source-secondary"
        projectSourceServerId={secondaryServerId}
      />,
    );
    try {
      await waitForHomeGovernance(() =>
        expect(
          screen.findByTestId('newApp.code:source-secondary'),
          'secondary Home Project is offered as Your code',
        ).toBeTruthy(),
      );
      expect(screen.findByTestId('newApp.code:source-active')).toBeNull();

      await screen.pressByTestIdAsync('newApp.continue');
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('project-deployments.draft')).toBeTruthy(),
      );
      await waitForHomeGovernance(() =>
        expect(screen.getTextContent()).toContain('Secondary Box'),
      );

      const requests = homes.requests.slice(requestBaseline);
      expect(
        requests.filter((r) => r.serverId === activeServerId && r.path.startsWith('/v1/projects/sources')),
      ).toEqual([]);
      expect(screen.getTextContent()).not.toContain('Active Box');
    } finally {
      await screen.unmount();
    }
  });

  it('keeps Browse all apps (StoreAppChooseModal + StoreAppListing) bound to the non-active Home scope and lifetime', async () => {
    const { activeServerId, secondaryServerId } = await createTwoHomeFixture();
    const { activeCatalog, secondaryCatalog } = await installDistinctCatalogs(
      activeServerId,
      secondaryServerId,
    );
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.show).mockClear();
    const requestBaseline = homes.requests.length;

    const screen = await renderScreen(
      <NewAppScreen
        onClose={vi.fn()}
        projectSourceId="source-secondary"
        projectSourceServerId={secondaryServerId}
      />,
    );
    let modalScreen: Awaited<ReturnType<typeof renderScreen>> | null = null;
    try {
      await waitForHomeGovernance(() =>
        expect(
          screen.findByTestId('newApp.catalog.secondary-only-app'),
          'NewAppScreen binds its inline catalog preview to the secondary Home',
        ).toBeTruthy(),
      );
      expect(screen.findByTestId('newApp.fromCatalog')).toBeTruthy();

      await screen.pressByTestIdAsync('newApp.fromCatalog');
      await waitForHomeGovernance(() =>
        expect(vi.mocked(Modal.show).mock.calls.length).toBeGreaterThan(0),
      );
      const modalConfig = vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as {
        component: React.ComponentType<Record<string, unknown>>;
        props: Record<string, unknown>;
      };
      const ModalComponent = modalConfig.component;

      modalScreen = await renderScreen(
        <ModalComponent
          {...modalConfig.props}
          onClose={vi.fn()}
          setChrome={vi.fn()}
        />,
      );

      // The catalog list inside StoreAppChooseModal must load from the secondary Home, never the active Home.
      const { CapabilityAddModalBody } = await import('@/components/capabilities/add/CapabilityAddModal');
      const catalogItems = () =>
        (modalScreen!.findByType(CapabilityAddModalBody).props.config as {
          catalog: { items: Array<{ key: string; item: { sourceId: string; itemId: string } }> };
        }).catalog.items;
      await waitForHomeGovernance(() =>
        expect(
          catalogItems().some(
            (row) =>
              row.item.sourceId === secondaryCatalog.appSourceId
              && row.item.itemId === 'secondary-only-app',
          ),
          'secondary Home app appears in StoreAppChooseModal',
        ).toBe(true),
      );
      expect(
        catalogItems().some(
          (row) =>
            row.item.sourceId === activeCatalog.appSourceId
            || row.item.itemId === 'active-only-app',
        ),
        'active Home app must not leak into StoreAppChooseModal',
      ).toBe(false);

      // Opening the listing detail must use the secondary Home lifetime and scope, never active Home.
      const secondaryRow = catalogItems().find(
        (row) =>
          row.item.sourceId === secondaryCatalog.appSourceId
          && row.item.itemId === 'secondary-only-app',
      )!;
      const collection = modalScreen.findAll(
        (node) =>
          node.props?.testID === 'newApp.chooseApp:collection'
          && typeof node.props?.model?.actions?.open === 'function',
      )[0];
      expect(collection, 'StoreAppChooseModal renders its Collection').toBeTruthy();
      await act(async () => {
        collection!.props.model.actions.open(secondaryRow.key);
      });
      await waitForHomeGovernance(() =>
        expect(
          modalScreen!.findByTestId('store.app.listing.header'),
          'secondary Home app listing detail renders',
        ).toBeTruthy(),
      );
      expect(modalScreen.getTextContent()).toContain('Secondary Only App');
      expect(modalScreen.getTextContent()).toContain('Secondary Apps');
      expect(modalScreen.getTextContent()).not.toContain('Active Only App');

      const allRequests = homes.requests.slice(requestBaseline);
      expect(
        allRequests.filter(
          (r) =>
            r.serverId === activeServerId
            && (r.path === '/apps.json' || r.path.startsWith('/v1/account/entity-rows/prompt-library')),
        ),
        'active Home must receive zero catalog or registry-sources requests from StoreAppChooseModal / StoreAppListing',
      ).toEqual([]);
    } finally {
      if (modalScreen) await modalScreen.unmount();
      await screen.unmount();
    }
  });

  it('preserves the bound non-active Home machine when All starters navigates to the Store', async () => {
    const { activeServerId, secondaryServerId, secondaryScopeServerId } = await createTwoHomeFixture();
    await installDistinctCatalogs(activeServerId, secondaryServerId);
    routerMock.spies.push.mockClear();

    const screen = await renderScreen(
      <NewAppScreen
        onClose={vi.fn()}
        projectSourceId="source-secondary"
        projectSourceServerId={secondaryServerId}
      />,
    );
    try {
      await waitForHomeGovernance(() =>
        expect(
          screen.findByTestId('newApp.allStarters'),
          'All starters link renders once secondary Home starters load',
        ).toBeTruthy(),
      );

      await screen.pressByTestIdAsync('newApp.allStarters');
      expect(routerMock.spies.push).toHaveBeenCalledTimes(1);
      const pushedHref = String(routerMock.spies.push.mock.calls[0]?.[0] ?? '');
      const parsedUrl = new URL(pushedHref, 'https://happier.local');
      expect(parsedUrl.pathname).toBe('/plugins');
      expect(parsedUrl.searchParams.get('view')).toBe('kind');
      expect(parsedUrl.searchParams.get('kind')).toBe('starter');
      expect(
        readStoreMachineRoute({ machine: parsedUrl.searchParams.get('machine') ?? undefined }),
        'Store starters route preserves the bound secondary Home serverId + machineId',
      ).toEqual({
        serverId: secondaryScopeServerId,
        machineId: 'machine-secondary',
      });
    } finally {
      await screen.unmount();
    }
  });
});
