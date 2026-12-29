import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

installUiListsCommonModuleMocks();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

vi.mock('@/utils/web/reactDomCjs', () => ({
  // ReactTestRenderer cannot mount DOM portals; keep the real popover/menu beneath this boundary.
  requireReactDOM: () => ({
    createPortal: (children: React.ReactNode) => children,
  }),
}));

const { Modal } = await import('@/modal');
const modalShowSpy = vi.spyOn(Modal, 'show').mockImplementation(() => '');

const { ProjectShellHeader } = await import('./ProjectShellHeader');
const {
  ProjectShellHeaderHost,
  ProjectPhoneHeadView,
  selectProjectHeaderProductionLiveAddress,
} = await import('./ProjectShellHeaderHost');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { ServerCredentialAccountScopeBindingProvider } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { t } = await import('@/text');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
// Warm the lazy defaultActionExecutor graph before test timers run.
await import('@/sync/ops/actions/defaultActionExecutor');

function makeWorkspaceRef(overrides?: Partial<WorkspaceRefV1>): WorkspaceRefV1 {
  return {
    id: 'ws-1',
    serverId: 'home-1',
    machineId: 'machine-1',
    rootPath: '/repo/demo',
    label: 'demo',
    ...overrides,
  } as WorkspaceRefV1;
}

describe('ProjectShellHeader Publish / live-address control (Plan 60 P60-R7)', () => {
  beforeEach(async () => {
    await homes.reset();
    modalShowSpy.mockReset();
  });

  afterEach(standardCleanup);

  it('shows a bordered Publish button beside New session before a live Production address exists and routes to onPublish', async () => {
    const onPublish = vi.fn();
    const onNewSession = vi.fn();
    const screen = await renderScreen(
      <ProjectShellHeader
        projectName="Demo"
        checkout={null}
        pages={[]}
        activePage="overview"
        onSelectPage={() => {}}
        onNewSession={onNewSession}
        publish={{ onPublish, liveAddress: null }}
        menuActions={[]}
      />,
    );

    const publishButton = screen.findHostByTestId('project-shell-header.publish');
    expect(publishButton).toBeTruthy();
    expect(screen.findHostByTestId('project-shell-header.newSession')).toBeTruthy();
    expect(screen.findHostByTestId('project-shell-header.liveAddress')).toBeNull();

    await React.act(async () => {
      publishButton!.props.onPress();
    });
    expect(onPublish).toHaveBeenCalledTimes(1);
    expect(onNewSession).not.toHaveBeenCalled();
  });

  it('replaces Publish with the live-address chip once Production is live and exposes Open, Copy address, Deployments, and Deploy an app…', async () => {
    const onPublish = vi.fn();
    const onOpen = vi.fn();
    const onCopy = vi.fn();
    const onOpenDeployments = vi.fn();

    const screen = await renderScreen(
      <ProjectShellHeader
        projectName="Demo"
        checkout={null}
        pages={[]}
        activePage="overview"
        onSelectPage={() => {}}
        onNewSession={() => {}}
        publish={{
          onPublish,
          liveAddress: {
            url: 'https://app.example.test/',
            displayAddress: 'app.example.test',
            onOpen,
            onCopy,
            onOpenDeployments,
          },
        }}
        menuActions={[]}
      />,
    );

    expect(screen.findHostByTestId('project-shell-header.publish')).toBeNull();
    const chip = screen.findHostByTestId('project-shell-header.liveAddress');
    expect(chip).toBeTruthy();
    expect(chip!.props.accessibilityLabel).toBe('app.example.test');

    const menu = screen.root
      .findAllByType(DropdownMenu)
      .find((node) => node.props.testID === 'project-shell-header.liveAddress.menu');
    expect(menu).toBeDefined();
    expect(menu!.props.items.map((item: { id: string }) => item.id)).toEqual([
      'open',
      'copy',
      'deployments',
      'publish',
    ]);

    await React.act(async () => { menu!.props.onSelect('open'); });
    await React.act(async () => { menu!.props.onSelect('copy'); });
    await React.act(async () => { menu!.props.onSelect('deployments'); });
    await React.act(async () => { menu!.props.onSelect('publish'); });

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onOpenDeployments).toHaveBeenCalledTimes(1);
    expect(onPublish).toHaveBeenCalledTimes(1);
  });

  it('selects only a non-removed, non-preview Production environment with a live address', () => {
    const baseItem = (
      envOverrides: Parameters<typeof createDeploymentEnvironmentHeaderV1>[0],
      liveAddress?: string | null,
    ): DeploymentEnvironmentCollectionV1['items'][number] => ({
      environment: createDeploymentEnvironmentHeaderV1(envOverrides),
      title: 'Env',
      projectSourceName: 'Demo',
      liveVersionTitle: null,
      currentDeployment: null,
      ...(liveAddress === undefined ? {} : { liveAddress }),
    });

    expect(selectProjectHeaderProductionLiveAddress(null)).toBeNull();
    expect(selectProjectHeaderProductionLiveAddress([])).toBeNull();
    expect(
      selectProjectHeaderProductionLiveAddress([
        baseItem({ id: 'staging', protection: 'nonProduction' }, 'https://staging.example.test/'),
        {
          ...baseItem({ id: 'preview', protection: 'production' }, 'https://pr-1.example.test/'),
          environment: {
            ...createDeploymentEnvironmentHeaderV1({ id: 'preview', protection: 'production' }),
            purpose: 'preview',
          },
        },
        {
          ...baseItem({ id: 'deleted', protection: 'production' }, 'https://old.example.test/'),
          environment: {
            ...createDeploymentEnvironmentHeaderV1({ id: 'deleted', protection: 'production' }),
            deletedAtMs: 1000,
          },
        },
        baseItem({ id: 'prod-no-url', protection: 'production' }, null),
      ]),
    ).toBeNull();

    expect(
      selectProjectHeaderProductionLiveAddress([
        baseItem({ id: 'staging', protection: 'nonProduction' }, 'https://staging.example.test/'),
        baseItem(
          { id: 'prod', serverId: 'home-1', projectSourceId: 'src-1', protection: 'production' },
          'https://demo.example.test/',
        ),
      ]),
    ).toEqual({
      url: 'https://demo.example.test/',
      displayAddress: 'demo.example.test',
      environmentId: 'prod',
      serverId: 'home-1',
      projectSourceId: 'src-1',
    });
  });

  it('routes ProjectShellHeaderHost Publish to the existing New app flow with zero deployment reads when the Project has no source', async () => {
    primeServerFeaturesSnapshot({ serverId: 'home-1', snapshot: { status: 'ready',
      features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
    const screen = await renderScreen(
      <AppPaneProvider>
        <ProjectShellHeaderHost
          workspaceRef={makeWorkspaceRef({ serverId: 'home-1', source: undefined })}
          activeRootPath="/repo/demo"
          onSelectRootPath={() => {}}
          page="overview"
        />
      </AppPaneProvider>,
    );

    const publishButton = screen.findHostByTestId('project-shell-header.publish');
    expect(publishButton).toBeTruthy();
    expect(screen.findHostByTestId('project-shell-header.liveAddress')).toBeNull();
    expect(homes.requests.filter((r) => r.path.includes('/v1/deployments/'))).toHaveLength(0);

    await React.act(async () => {
      publishButton!.props.onPress();
    });

    expect(modalShowSpy).toHaveBeenCalledTimes(1);
    expect(modalShowSpy.mock.calls[0]?.[0]).toMatchObject({
      chrome: expect.objectContaining({ testID: 'newApp.dialog' }),
      props: expect.objectContaining({
        projectSourceId: null,
        projectSourceServerId: 'home-1',
        projectCheckout: {
          serverId: 'home-1',
          machineId: 'machine-1',
          path: '/repo/demo',
          projectName: 'demo',
        },
      }),
    });
  });

  it('passes projectSourceId into New app from ProjectShellHeaderHost and switches to liveAddress when Production is live', async () => {
    const serverId = await homes.addHome({
      name: 'Publish Home',
      serverUrl: 'https://publish-header.test',
      accountId: 'alice',
    });
    const account = await captureLazyActionAccountContext(serverId);
    const projectSourceId = 'src-live-1';
    const detail = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({
        id: 'env-prod',
        serverId,
        projectSourceId,
        protection: 'production',
        owner: { kind: 'account', accountId: 'alice' },
      }),
    });
    const active = createDeploymentReceiptDetailV1({
      deployment: {
        ...createDeploymentReceiptHeaderV1({
          id: 'dep-1',
          environmentId: detail.environment.id,
          targetLinkId: detail.environment.runtimeTargetLinkId!,
          state: 'succeeded',
          contentArtifactId: 'dep-art-1',
        }),
        contentArtifactId: 'dep-art-1',
      },
    });
    const link = createDeploymentTargetLinkHeaderV1({
      id: detail.environment.runtimeTargetLinkId!,
      environmentId: detail.environment.id,
      activeDeploymentId: active.deployment.id,
    });
    const domain = DeploymentDomainHeaderV1Schema.parse({
      v: 1,
      id: 'dom-1',
      environmentId: detail.environment.id,
      targetLinkId: link.id,
      revision: 1,
      state: 'active',
      contentArtifactId: 'dom-art-1',
      contentHeaderVersion: 1,
      contentBodyVersion: 1,
      createdByAccountId: 'alice',
      createdAtMs: 1000,
      updatedAtMs: 1000,
    });
    await account.createArtifactDocument({
      artifactId: detail.environment.contentArtifactId!,
      header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' },
      body: JSON.stringify(detail.content),
    });
    await account.createArtifactDocument({
      artifactId: active.deployment.contentArtifactId!,
      header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Deploy 1' },
      body: JSON.stringify(active.content),
    });
    await account.createArtifactDocument({
      artifactId: domain.contentArtifactId!,
      header: { kind: 'deployment-domain.v1', title: 'Live Domain' },
      body: JSON.stringify({
        hostname: 'live-demo.example.test',
        target: { service: 'app', containerPort: 3000 },
      }),
    });
    homes.answer(serverId, '/v1/deployments/environments', {
      body: {
        ok: true,
        items: [detail.environment],
        currentDeployments: [active.deployment],
        runtimeTargetLinks: [link],
        servingDeployments: [active.deployment],
        liveAddressDomains: [domain],
        nextCursor: null,
      },
    });

    const binding = Object.assign(account.accountLifetime, {
      serverId,
      accountId: 'alice',
      revision: 1,
    });
    const screen = await renderScreen(
      <AppPaneProvider>
        <ServerCredentialAccountScopeBindingProvider
          serverId={serverId}
          state={{ resolution: { kind: 'bound', scope: account.accountLifetime.scope }, binding }}
        >
          <ProjectShellHeaderHost
            workspaceRef={makeWorkspaceRef({
              serverId,
              source: { sourceId: projectSourceId, revision: 1 },
            })}
            activeRootPath="/repo/demo"
            onSelectRootPath={() => {}}
            page="overview"
          />
        </ServerCredentialAccountScopeBindingProvider>
      </AppPaneProvider>,
    );

    try {
      await vi.waitFor(() => {
        expect(screen.findHostByTestId('project-shell-header.liveAddress')).toBeTruthy();
      }, { timeout: 10_000 });
      expect(screen.findHostByTestId('project-shell-header.publish')).toBeNull();
      expect(screen.findHostByTestId('project-shell-header.liveAddress')!.props.accessibilityLabel).toBe(
        'live-demo.example.test',
      );

      const menu = screen.root
        .findAllByType(DropdownMenu)
        .find((node) => node.props.testID === 'project-shell-header.liveAddress.menu')!;
      await React.act(async () => {
        menu.props.onSelect('publish');
      });
      expect(modalShowSpy).toHaveBeenCalledTimes(1);
      expect(modalShowSpy.mock.calls[0]?.[0]).toMatchObject({
        chrome: expect.objectContaining({ testID: 'newApp.dialog' }),
        props: expect.objectContaining({
          projectSourceId,
          projectSourceServerId: serverId,
        }),
      });
    } finally {
      await screen.unmount();
      account.dispose();
    }
  });

  it('surfaces Publish and live address in ProjectPhoneHeadView overflow menu', async () => {
    const onPublish = vi.fn();
    const onOpen = vi.fn();
    const screen = await renderScreen(
      <ProjectPhoneHeadView
        project={{ serverId: 'home-1', projectKey: 'proj-1' }}
        launchers={{
          testIdPrefix: 'project-header',
          showWorktreesButton: false,
        }}
        publish={{
          onPublish,
          liveAddress: {
            url: 'https://phone.example.test/',
            displayAddress: 'phone.example.test',
            onOpen,
            onCopy: () => {},
            onOpenDeployments: () => {},
          },
        }}
      />,
    );
    const menu = screen.root
      .findAllByType(DropdownMenu)
      .find((node) =>
        node.props.items.some((item: { title: string }) => item.title === t('settingsAppearance.glassControls.look')),
      )!;
    expect(menu.props.items.map((item: { id: string }) => item.id)).toEqual([
      'live-address',
      'publish',
      'look',
    ]);
    await React.act(async () => { menu.props.onSelect('live-address'); });
    await React.act(async () => { menu.props.onSelect('publish'); });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onPublish).toHaveBeenCalledTimes(1);
  });

  it('keeps Publish as a labelled bordered button in the compact band, makes New session quiet, and collapses Publish only in twoRows (D1/D5)', async () => {
    const screen = await renderScreen(
      <ProjectShellHeader
        projectName="Demo"
        checkout={null}
        pages={[]}
        activePage="overview"
        onSelectPage={() => {}}
        onNewSession={() => {}}
        publish={{ onPublish: () => {}, liveAddress: null }}
        menuActions={[]}
      />,
    );
    const band = screen.findHostByTestId('project-shell-header')!;
    const publishLabel = t('newApp.publish');
    const findRoundButton = (id: string) =>
      screen.root.findAll((node) => node.props?.testID === id && 'display' in node.props)[0];
    const findIconButton = (id: string) =>
      screen.root.findAll((node) => node.props?.testID === id && 'iconName' in node.props)[0];

    // Full width (>= 960): Publish is bordered secondary, New session is quiet ghost.
    await React.act(async () => {
      band.props.onLayout({ nativeEvent: { layout: { width: 1200, height: 56 } } });
    });
    const fullPublishBtn = findRoundButton('project-shell-header.publish');
    const fullNewSessionBtn = findRoundButton('project-shell-header.newSession');
    expect(fullPublishBtn?.props.display).toBe('secondary');
    expect(fullPublishBtn?.props.title).toBe(publishLabel);
    expect(fullNewSessionBtn?.props.display).toBe('ghost');

    // Compact band (720 <= width < 960): Publish stays a labelled bordered button; New session is an IconButton.
    await React.act(async () => {
      band.props.onLayout({ nativeEvent: { layout: { width: 840, height: 56 } } });
    });
    const compactPublishBtn = findRoundButton('project-shell-header.publish');
    const compactNewSessionIcon = findIconButton('project-shell-header.newSession');
    expect(compactPublishBtn?.props.display).toBe('secondary');
    expect(compactPublishBtn?.props.title).toBe(publishLabel);
    expect(compactNewSessionIcon).toBeDefined();

    // Narrow twoRows band (< 720): Publish collapses to an IconButton.
    await React.act(async () => {
      band.props.onLayout({ nativeEvent: { layout: { width: 640, height: 56 } } });
    });
    const twoRowsPublishIcon = findIconButton('project-shell-header.publish');
    expect(twoRowsPublishIcon).toBeDefined();
    expect(twoRowsPublishIcon?.props.accessibilityLabel).toBe(publishLabel);
  });

  it('uses the dedicated newApp.publish translation key in ProjectPhoneHeadView when no live address exists (D5)', async () => {
    const screen = await renderScreen(
      <ProjectPhoneHeadView
        project={{ serverId: 'home-1', projectKey: 'proj-1' }}
        launchers={{
          testIdPrefix: 'project-header',
          showWorktreesButton: false,
        }}
        publish={{
          onPublish: () => {},
          liveAddress: null,
        }}
      />,
    );
    const menu = screen.root
      .findAllByType(DropdownMenu)
      .find((node) =>
        node.props.items.some((item: { id: string }) => item.id === 'publish'),
      )!;
    const publishRow = menu.props.items.find((item: { id: string }) => item.id === 'publish');
    expect(publishRow?.title).toBe(t('newApp.publish'));
  });

  it('folds Look into the overflow menu in twoRows so the Project name keeps its room (N1)', async () => {
    const onOpenLook = vi.fn();
    const screen = await renderScreen(
      <ProjectShellHeader
        projectName="Project header QA"
        checkout={null}
        pages={[]}
        activePage="overview"
        onSelectPage={() => {}}
        onNewSession={() => {}}
        publish={{ onPublish: () => {}, liveAddress: null }}
        look={<React.Fragment>{React.createElement('View', { testID: 'project-look' })}</React.Fragment>}
        onOpenLook={onOpenLook}
        onCustomizeTabs={() => {}}
        menuActions={[
          { id: 'available-on', title: 'Available on', onSelect: () => {} },
          { id: 'forget', title: 'Forget', category: 'retire', destructive: true, onSelect: () => {} },
        ]}
      />,
    );
    const band = screen.findHostByTestId('project-shell-header')!;

    // Compact band (840px): Look stays inline in the header actions; header orders Customize… before Forget (N10).
    await React.act(async () => {
      band.props.onLayout({ nativeEvent: { layout: { width: 840, height: 56 } } });
    });
    expect(screen.findHostByTestId('project-look')).toBeTruthy();
    const findOverflowMenu = () =>
      screen.root
        .findAllByType(DropdownMenu)
        .find((node) => node.props.items?.some((item: { id: string }) => item.id === 'customize-project-tabs'));
    expect(findOverflowMenu()?.props.items.map((item: { id: string }) => item.id)).toEqual([
      'available-on',
      'customize-project-tabs',
      'forget',
    ]);

    // Narrow twoRows band (640px): Look folds out of row 1 into the trailing personalisation group before Customize… (N1/N3/N10).
    await React.act(async () => {
      band.props.onLayout({ nativeEvent: { layout: { width: 640, height: 56 } } });
    });
    expect(screen.findHostByTestId('project-look')).toBeNull();
    const twoRowsMenu = findOverflowMenu();
    expect(twoRowsMenu?.props.items.map((item: { id: string }) => item.id)).toEqual([
      'available-on',
      'look',
      'customize-project-tabs',
      'forget',
    ]);
    await React.act(async () => {
      twoRowsMenu!.props.onSelect('look');
    });
    expect(onOpenLook).toHaveBeenCalledTimes(1);
  });

  it('reveals a truncated Project name through the shared tooltip and focus ring, and keeps untruncated names out of Tab order (N6/N8/N9)', async () => {
    const longName = 'qa-deploy-core-c-20261211-very-long-project-name';
    const { StyleSheet } = await import('react-native');
    const screen = await renderScreen(
      <ProjectShellHeader
        projectName={longName}
        checkout={null}
        pages={[]}
        activePage="overview"
        onSelectPage={() => {}}
        onNewSession={null}
        menuActions={[]}
      />,
    );

    const getIdentity = () => screen.findHostByTestId('project-shell-header.identity')!;
    expect(getIdentity()).toBeTruthy();
    // N9: untruncated identity is explicitly excluded from the web Tab order.
    expect(getIdentity().props.tabIndex).toBe(-1);
    expect(getIdentity().props.focusable).toBe(false);

    // Before truncation is measured, hovering does not show a tooltip.
    await React.act(async () => {
      getIdentity().props.onHoverIn?.({ currentTarget: { scrollWidth: 120, clientWidth: 120 } });
    });
    expect(
      screen.root.findAll((node) => node.props?.testID === 'project-shell-header.name.tooltip'),
    ).toHaveLength(0);

    // Once the name overflows its container, it enters Tab order, uses the shared delegated focus ring (N8), and reveals the full name.
    await React.act(async () => {
      getIdentity().props.onHoverIn?.({ currentTarget: { scrollWidth: 320, clientWidth: 180 } });
    });
    expect(getIdentity().props.tabIndex).toBe(0);
    expect(getIdentity().props.focusable).toBe(true);
    const identityStyle = StyleSheet.flatten(getIdentity().props.style) as Record<string, unknown>;
    expect(identityStyle.outlineStyle).toBe('none');
    const tooltip = screen.root.findAll(
      (node) => node.props?.testID === 'project-shell-header.name.tooltip' && node.props?.label === longName,
    );
    expect(tooltip.length).toBeGreaterThan(0);
  });
});
