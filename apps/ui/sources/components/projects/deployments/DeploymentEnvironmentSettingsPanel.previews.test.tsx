// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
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

it('hides the Previews settings section for platform targets that do not support PR previews while keeping it for own-server targets', async () => {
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
  const platformLink = createDeploymentTargetLinkHeaderV1({
    id: 'link-platform-1',
    environmentId: ownServerDetail.environment.id,
    role: 'runtime',
    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'vercel' } },
    targetKind: 'vercel',
    machines: [],
    members: [],
  });
  const platformDetail: DeploymentEnvironmentReadDetailV1 = {
    ...ownServerDetail,
    environment: { ...ownServerDetail.environment, runtimeTargetLinkId: platformLink.id },
    targetLinks: [{ targetLink: platformLink, content: {} }],
    runtimeTargetLink: platformLink,
    memberVersions: {},
    secretRevisions: [],
    builtInUrls: [],
  };
  const ownServerReadDetail: DeploymentEnvironmentReadDetailV1 = {
    ...ownServerDetail,
    runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(ownServerDetail) ?? null,
    memberVersions: {},
    secretRevisions: [],
    builtInUrls: [],
  };
  const controller = createDeploymentReadControllerV1({
    scope: { serverId: serverIdentityId, accountId: 'account-a', projectSourceId: ownServerDetail.environment.projectSourceId },
    transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: ownServerDetail }),
      listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
    },
  });
  try {
    const platformScreen = await renderScreen(
      <ListPresentationProvider value="page">
        <DeploymentEnvironmentSettingsPanel
          detail={platformDetail}
          controller={controller}
          definitionDocument={{ document: '', changed: false, change() {} }}
          lifetime={null}
          demand={{ mounted: false, visible: false, focused: false }}
          machineName={id => id}
          environmentTitle={() => null}
        />
      </ListPresentationProvider>,
    );
    try {
      expect(platformScreen.findByTestId('project-deployments.environment.settings.previews')).toBeNull();
    } finally {
      await platformScreen.unmount();
    }
    const ownServerScreen = await renderScreen(
      <ListPresentationProvider value="page">
        <DeploymentEnvironmentSettingsPanel
          detail={ownServerReadDetail}
          controller={controller}
          definitionDocument={{ document: '', changed: false, change() {} }}
          lifetime={null}
          demand={{ mounted: false, visible: false, focused: false }}
          machineName={id => id}
          environmentTitle={() => null}
        />
      </ListPresentationProvider>,
    );
    try {
      expect(ownServerScreen.findByTestId('project-deployments.environment.settings.previews')).not.toBeNull();
    } finally {
      await ownServerScreen.unmount();
    }
  } finally {
    controller.retire();
  }
});
