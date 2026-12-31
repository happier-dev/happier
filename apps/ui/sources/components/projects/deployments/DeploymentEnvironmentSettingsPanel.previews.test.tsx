// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { DeploymentTargetLinkProviderContentV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { createDeploymentReadControllerV1, selectDeploymentRuntimeTargetLinkV1, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@react-navigation/native', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('@/utils/web/reactDomCjs', async () => (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

// Source graph loading belongs to suite setup, outside the test timeout.
const { DeploymentEnvironmentSettingsPanel } = await import('./DeploymentEnvironmentSettingsPanel');
const { DeploymentRegistryCredentials } = await import('./DeploymentRegistryCredentials');
vi.mock('@/components/ui/popover', async importOriginal => (await import('@/dev/testkit/mocks/popover'))
  .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

afterEach(() => {
  standardCleanup();
});

it('explains the saved secret format in Container registries', async () => {
  const base = createDeploymentEnvironmentDetailV1();
  const detail: DeploymentEnvironmentReadDetailV1 = { ...base,
    runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(base) ?? null,
    memberVersions: {}, secretRevisions: [], builtInUrls: [],
  };
  const screen = await renderScreen(<ListPresentationProvider value="page">
    <DeploymentRegistryCredentials detail={detail} editing={null} lifetime={null} controllerMachineName={null} />
  </ListPresentationProvider>);
  try {
    expect(screen.getTextContent()).toContain(t('deploymentRecovery.registrySecretFormat'));
  } finally { await screen.unmount(); }
});

it('keeps Workers Builds choices and shows a retryable continuation error', async () => {
  const base = createDeploymentEnvironmentDetailV1();
  const link = createDeploymentTargetLinkHeaderV1({
    environmentId: base.environment.id, role: 'runtime', targetKind: 'cloudflare-workers',
    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' } },
    machines: [], members: [],
  });
  const detail: DeploymentEnvironmentReadDetailV1 = { ...base, runtimeTargetLink: link,
    environment: { ...base.environment, runtimeTargetLinkId: link.id },
    memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const controller = createDeploymentReadControllerV1({
    scope: { serverId: detail.environment.serverId, accountId: 'owner', projectSourceId: detail.environment.projectSourceId },
    transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
    },
  });
  const { id: environmentId, revision } = detail.environment;
  const updateWorkerBuilds = vi.fn<NonNullable<NonNullable<React.ComponentProps<typeof DeploymentEnvironmentSettingsPanel>['editing']>['actions']['updateWorkerBuilds']>>()
    .mockResolvedValueOnce({ ok: true, environmentId, revision,
      workerBuildsOptions: { options: [{ value: 'one', label: 'First Worker' }], nextCursor: 'second' } })
    .mockRejectedValueOnce(new Error('read unavailable'))
    .mockResolvedValueOnce({ ok: true, environmentId, revision,
      workerBuildsOptions: { options: [{ value: 'two', label: 'Second Worker' }] } });
  const screen = await renderScreen(<ListPresentationProvider value="page">
    <DeploymentEnvironmentSettingsPanel detail={detail} controller={controller} definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }}
      lifetime={null} demand={{ mounted: false, visible: false, focused: false }} machineName={id => id} environmentTitle={() => null}
      editing={{ actions: { updateWorkerBuilds, setController: vi.fn(), updateEnvironment: vi.fn() }, serverId: detail.environment.serverId,
        review: { pendingId: null, request() {}, open() {} }, onChanged() {} }} />
  </ListPresentationProvider>);
  try {
    const menu = () => screen.findAllByType(DropdownMenu)
      .find(node => node.props.testID === 'project-deployments.environment.settings.worker-builds')!;
    await screen.pressByTestIdAsync('project-deployments.environment.settings.worker-builds');
    await vi.waitFor(() => expect(menu().props.items.map((item: { title: string }) => item.title)).toContain('First Worker'));
    await screen.pressByTestIdAsync('dropdown-option-more');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('common.error')));
    expect(screen.getTextContent()).toContain('First Worker');
    await screen.pressByTestIdAsync('dropdown-option-more');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Second Worker'));
    expect(screen.getTextContent()).toContain('First Worker');
    expect(screen.getTextContent()).not.toContain(t('common.error'));
    expect(updateWorkerBuilds.mock.calls.slice(1).map(([, input]) => input.cursor)).toEqual(['second', 'second']);
  } finally { await screen.unmount(); controller.retire(); }
});

it.each([
  { runtime: 'own server', automaticBuilds: true, reason: null },
  { runtime: 'Vercel', automaticBuilds: true, reason: null },
  { runtime: 'Vercel', automaticBuilds: false, reason: null },
  { runtime: 'Vercel', automaticBuilds: undefined, reason: null },
  { runtime: 'Vercel without a controller', automaticBuilds: true, reason: 'needsController' },
  { runtime: 'Vercel without Git access', automaticBuilds: undefined, reason: 'needsGitConnection' },
  { runtime: 'Cloudflare Pages', automaticBuilds: undefined, reason: 'branchVariablesUnsupported' },
])('shows Preview settings for $runtime with automatic builds $automaticBuilds', async ({ runtime, automaticBuilds, reason }) => {
  const serverIdentityId = `srv_${'e'.repeat(32)}`;
  const base = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId }),
  });
  const ownServerDetail = {
    ...base,
    content: {
      ...base.content,
      definition: { kind: 'repository' as const, ref: 'main', compose: { path: 'compose.yaml', profiles: [], services: [], primaryService: 'app' } },
      previewTemplate: {
        v: 1 as const,
        enabled: false,
        forkPreviews: 'off' as const,
        repository: { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/app' },
        runtimeTargetLinkId: base.environment.runtimeTargetLinkId ?? 'link-own-server-1',
        domain: null,
        bindingBlueprints: [],
        data: [],
      },
    },
  };
  const ownServer = runtime === 'own server';
  const pages = runtime === 'Cloudflare Pages';
  const platformLink = createDeploymentTargetLinkHeaderV1({
    id: 'link-platform-1',
    environmentId: ownServerDetail.environment.id,
    role: 'runtime',
    source: { kind: 'plugin', contribution: pages
      ? { pluginId: 'happier.deploy.cloudflare', localId: 'pages' }
      : { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
    targetKind: pages ? 'pages' : 'vercel',
    machines: [],
    members: [],
  });
  const repository = ownServerDetail.content.previewTemplate.repository;
  const credentialPlugin = pages ? 'happier.deploy.cloudflare' : 'happier.deploy.vercel';
  const providerContent: DeploymentTargetLinkProviderContentV1 = {
    providerIdentity: { providerAccountId: 'team-one', providerResourceId: 'acme-app', providerEnvironment: 'production' },
    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
    credentialPrincipal: { kind: 'account', accountId: 'owner',
      purpose: { consumer: { pluginId: credentialPlugin, localId: 'link' }, purpose: 'deploy.manage' },
      target: { kind: 'account', account: { service: { pluginId: credentialPlugin, localId: 'service' }, accountId: 'token' } } },
    sourceMethod: 'gitIntegration' as const,
    repositoryAccess: reason === 'needsGitConnection'
      ? { status: 'needsGitAccess' as const, repository } : { status: 'ready' as const, repository },
    preparedNative: { projectName: 'acme-app', gitSource: { type: 'github' as const, repoId: '123' },
      ...(automaticBuilds === undefined ? {} : { previewsAutoDeploy: automaticBuilds }) },
  };
  const detail: DeploymentEnvironmentReadDetailV1 = {
    ...ownServerDetail,
    ...(ownServer ? {
      targetLinks: [...ownServerDetail.targetLinks, { targetLink: platformLink, content: providerContent }],
    } : {
      environment: { ...ownServerDetail.environment, runtimeTargetLinkId: platformLink.id,
        controllerMachineId: reason === 'needsController' ? null : ownServerDetail.environment.controllerMachineId },
      content: { ...ownServerDetail.content, previewTemplate: {
        ...ownServerDetail.content.previewTemplate, runtimeTargetLinkId: platformLink.id,
      } },
      targetLinks: [{ targetLink: platformLink, content: providerContent }],
    }),
    runtimeTargetLink: ownServer ? selectDeploymentRuntimeTargetLinkV1(ownServerDetail) ?? null : platformLink,
    memberVersions: {},
    secretRevisions: [],
    builtInUrls: [],
  };
  const controller = createDeploymentReadControllerV1({
    scope: { serverId: serverIdentityId, accountId: 'account-a', projectSourceId: ownServerDetail.environment.projectSourceId },
    transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
    },
  });
  const screen = await renderScreen(
    <ListPresentationProvider value="page">
      <DeploymentEnvironmentSettingsPanel
        detail={detail}
        controller={controller}
        definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }}
        lifetime={null}
        demand={{ mounted: false, visible: false, focused: false }}
        machineName={id => id}
        environmentTitle={() => null}
      />
    </ListPresentationProvider>,
  );
  try {
    const section = 'project-deployments.environment.settings.previews';
    expect(screen.findByTestId(section)).not.toBeNull();
    if (reason) {
      expect(screen.findByTestId(`${section}.template.${reason}`)).not.toBeNull();
      expect(screen.findByTestId(`${section}.template.data`)).toBeNull();
    } else {
      expect(screen.findByTestId(`${section}.template.data`)).not.toBeNull();
    }
    const automaticHint = "Vercel also builds this project's pull requests by itself, so each commit is built twice. You can turn that off in Vercel.";
    expect(screen.getTextContent().includes(automaticHint)).toBe(!ownServer && reason === null && automaticBuilds === true);
  } finally {
    await screen.unmount();
    controller.retire();
  }
});
