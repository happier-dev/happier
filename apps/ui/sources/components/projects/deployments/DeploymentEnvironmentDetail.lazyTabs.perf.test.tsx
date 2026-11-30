import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeploymentReadControllerV1,
  type DeploymentReadTransportV1,
} from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { standardCleanup } from '@/dev/testkit';
import { renderAccountScreen as renderScreen } from '@/dev/testkit/render/renderAccountScreen';

const loaded = vi.hoisted(() => ({
  variablesPanel: 0,
  secretRequests: 0,
  domainsPanel: 0,
  telemetryPanel: 0,
  permissionsPanel: 0,
  settingsPanel: 0,
  logsCompanion: 0,
  dispositionSheet: 0,
  linkMachineSheet: 0,
  fleetSheet: 0,
  restoreSheet: 0,
  promotionSheet: 0,
  reinstallSheet: 0,
  ciTokenSheet: 0,
  databasePage: 0,
  serviceCommandSheet: 0,
}));

vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/utils/web/reactDomCjs', async () =>
  (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ renderCustomModals: true }).module;
});
// Isolate DeploymentEnvironmentDetail's own edge to DeploymentTelemetryPanel from the unrelated
// SubjectTriggersSection -> SessionView -> LocalServiceCaptureView transitive import chain.
vi.mock('@/components/sessions/localServices/LocalServiceCaptureView', () => ({
  LocalServiceCaptureView: () => null,
}));

vi.mock('./DeploymentVariablesPanel', () => {
  loaded.variablesPanel += 1;
  return { DeploymentVariablesPanel: () => React.createElement('View', { testID: 'lazy.DeploymentVariablesPanel' }) };
});
vi.mock('./DeploymentSecretRequests', () => {
  loaded.secretRequests += 1;
  return { DeploymentSecretRequests: () => React.createElement('View', { testID: 'lazy.DeploymentSecretRequests' }) };
});
vi.mock('./DeploymentDomainsPanel', () => {
  loaded.domainsPanel += 1;
  return { DeploymentDomainsPanel: () => React.createElement('View', { testID: 'lazy.DeploymentDomainsPanel' }) };
});
vi.mock('./DeploymentTelemetryPanel', () => {
  loaded.telemetryPanel += 1;
  return { DeploymentTelemetryPanel: () => React.createElement('View', { testID: 'lazy.DeploymentTelemetryPanel' }) };
});
vi.mock('./DeploymentPermissionsPanel', () => {
  loaded.permissionsPanel += 1;
  return { DeploymentPermissionsPanel: () => React.createElement('View', { testID: 'lazy.DeploymentPermissionsPanel' }) };
});
vi.mock('./DeploymentEnvironmentSettingsPanel', () => {
  loaded.settingsPanel += 1;
  return { DeploymentEnvironmentSettingsPanel: () => React.createElement('View', { testID: 'lazy.DeploymentEnvironmentSettingsPanel' }) };
});
vi.mock('./EnvironmentLogsCompanion', () => {
  loaded.logsCompanion += 1;
  return { EnvironmentLogsCompanion: () => React.createElement('View', { testID: 'lazy.EnvironmentLogsCompanion' }) };
});
vi.mock('./DeploymentDispositionSheet', () => {
  loaded.dispositionSheet += 1;
  return { showDeploymentDispositionSheet: vi.fn() };
});
vi.mock('./DeploymentLinkMachineSheet', () => {
  loaded.linkMachineSheet += 1;
  return { showDeploymentLinkMachineSheet: vi.fn() };
});
vi.mock('./DeploymentFleetSheet', () => {
  loaded.fleetSheet += 1;
  return { showDeploymentFleetSheet: vi.fn() };
});
vi.mock('./DeploymentRestoreSheet', () => {
  loaded.restoreSheet += 1;
  return { showDeploymentRestoreSheet: vi.fn() };
});
vi.mock('./DeploymentPromotionSheet', () => {
  loaded.promotionSheet += 1;
  return { showDeploymentPromotionSheet: vi.fn() };
});
vi.mock('./DeploymentReinstallSheet', () => {
  loaded.reinstallSheet += 1;
  return { showDeploymentReinstallSheet: vi.fn() };
});
vi.mock('./DeploymentCiToken', () => {
  loaded.ciTokenSheet += 1;
  return { showDeploymentCiTokenSheet: vi.fn() };
});
vi.mock('./DeploymentDatabasePage', () => {
  loaded.databasePage += 1;
  return {
    showDeploymentAddSheet: vi.fn(),
    showDeploymentTemplateUpdateSheet: vi.fn(),
    showDeploymentAppSourcesSheet: vi.fn(),
    showManagedDataSheet: vi.fn(),
  };
});
vi.mock('@/components/machines/services/command/ServiceCommandSheet', () => {
  loaded.serviceCommandSheet += 1;
  return { showServiceCommandSheet: vi.fn() };
});

function createTestController() {
  const detail = createDeploymentEnvironmentDetailV1();
  const transport: DeploymentReadTransportV1 = {
    listDomains: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    listEnvironments: async () => ({
      ok: true,
      value: { items: [{ environment: detail.environment, title: detail.content.name }], nextCursor: null },
    }),
    readEnvironment: async () => ({ ok: true, value: detail }),
    listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
    readReceipt: async () => ({ ok: false, failure: { code: 'not_found', retryable: false } }),
  };
  return {
    controller: createDeploymentReadControllerV1({
      scope: {
        serverId: detail.environment.serverId,
        accountId: 'alice',
        projectSourceId: detail.environment.projectSourceId,
      },
      transport,
    }),
    environmentId: detail.environment.id,
    serverId: detail.environment.serverId,
  };
}

const beforeImport = { ...loaded };
const { DeploymentEnvironmentDetail } = await import('./DeploymentEnvironmentDetail');

function loadedDelta() {
  return {
    variablesPanel: loaded.variablesPanel - beforeImport.variablesPanel,
    secretRequests: loaded.secretRequests - beforeImport.secretRequests,
    domainsPanel: loaded.domainsPanel - beforeImport.domainsPanel,
    telemetryPanel: loaded.telemetryPanel - beforeImport.telemetryPanel,
    permissionsPanel: loaded.permissionsPanel - beforeImport.permissionsPanel,
    settingsPanel: loaded.settingsPanel - beforeImport.settingsPanel,
    logsCompanion: loaded.logsCompanion - beforeImport.logsCompanion,
    dispositionSheet: loaded.dispositionSheet - beforeImport.dispositionSheet,
    linkMachineSheet: loaded.linkMachineSheet - beforeImport.linkMachineSheet,
    fleetSheet: loaded.fleetSheet - beforeImport.fleetSheet,
    restoreSheet: loaded.restoreSheet - beforeImport.restoreSheet,
    promotionSheet: loaded.promotionSheet - beforeImport.promotionSheet,
    reinstallSheet: loaded.reinstallSheet - beforeImport.reinstallSheet,
    ciTokenSheet: loaded.ciTokenSheet - beforeImport.ciTokenSheet,
    databasePage: loaded.databasePage - beforeImport.databasePage,
    serviceCommandSheet: loaded.serviceCommandSheet - beforeImport.serviceCommandSheet,
  };
}

describe('DeploymentEnvironmentDetail lazy tabs and sheets (F8)', () => {
  afterEach(async () => {
    await standardCleanup();
  });

  it('does not eagerly load closed tab panels, logs companion, or modal sheets when rendering Overview', async () => {
    const { controller, environmentId, serverId } = createTestController();
    const screen = await renderScreen(
      <DeploymentEnvironmentDetail
        controller={controller}
        environmentId={environmentId}
        demand={{ mounted: true, visible: true, focused: true }}
        accountId="alice"
        serverId={serverId}
        phone={false}
        onOpenReceipt={() => {}}
        deploy={null}
        review={{ pendingId: null, open: () => {}, request: () => {} }}
      />,
    );

    await vi.waitFor(() => {
      expect(screen.findByTestId('project-deployments.environment.header')).not.toBeNull();
    });

    expect(loadedDelta()).toEqual({
      variablesPanel: 0,
      secretRequests: 0,
      domainsPanel: 0,
      telemetryPanel: 0,
      permissionsPanel: 0,
      settingsPanel: 0,
      logsCompanion: 0,
      dispositionSheet: 0,
      linkMachineSheet: 0,
      fleetSheet: 0,
      restoreSheet: 0,
      promotionSheet: 0,
      reinstallSheet: 0,
      ciTokenSheet: 0,
      databasePage: 0,
      serviceCommandSheet: 0,
    });

    await screen.unmount();
    controller.retire();
  });

  it('loads the Variables tab panels on demand when opening the variables tab while keeping other closed tabs and sheets unloaded', async () => {
    const { controller, environmentId, serverId } = createTestController();
    const screen = await renderScreen(
      <DeploymentEnvironmentDetail
        controller={controller}
        environmentId={environmentId}
        demand={{ mounted: true, visible: true, focused: true }}
        accountId="alice"
        serverId={serverId}
        phone={false}
        destination={{ tab: 'variables', section: null }}
        onOpenReceipt={() => {}}
        deploy={null}
        review={{ pendingId: null, open: () => {}, request: () => {} }}
      />,
    );

    await vi.waitFor(() => {
      expect(screen.findByTestId('lazy.DeploymentVariablesPanel')).not.toBeNull();
      expect(screen.findByTestId('lazy.DeploymentSecretRequests')).not.toBeNull();
    });

    const delta = loadedDelta();
    expect(delta.variablesPanel).toBe(1);
    expect(delta.secretRequests).toBe(1);
    expect(delta.domainsPanel).toBe(0);
    expect(delta.telemetryPanel).toBe(0);
    expect(delta.permissionsPanel).toBe(0);
    expect(delta.settingsPanel).toBe(0);
    expect(delta.logsCompanion).toBe(0);
    expect(delta.dispositionSheet).toBe(0);
    expect(delta.linkMachineSheet).toBe(0);
    expect(delta.fleetSheet).toBe(0);
    expect(delta.restoreSheet).toBe(0);
    expect(delta.promotionSheet).toBe(0);
    expect(delta.reinstallSheet).toBe(0);
    expect(delta.ciTokenSheet).toBe(0);
    expect(delta.databasePage).toBe(0);
    expect(delta.serviceCommandSheet).toBe(0);

    await screen.unmount();
    controller.retire();
  });

  it('starts single-host machine services and trigger reads as soon as detail lands while keeping arrival.body visually held', async () => {
    const { createDeferred } = await import('@/dev/testkit');
    const machineServicesModule = await import('@/components/machines/services/useMachineServicesList');
    const automationsModule = await import('@/components/workflows/triggers/useResourceAutomationsSection');
    const servicesSpy = vi.spyOn(machineServicesModule, 'useMachineServicesList');
    const automationsSpy = vi.spyOn(automationsModule, 'useResourceAutomationsSectionDeferred');

    const baseDetail = createDeploymentEnvironmentDetailV1();
    const hostMachineId = baseDetail.environment.controllerMachineId;
    const hostLink = baseDetail.targetLinks[0]!.targetLink;
    const detail = {
      ...baseDetail,
      environment: {
        ...baseDetail.environment,
        runtimeTargetLinkId: hostLink.id,
      },
      targetLinks: [{
        ...baseDetail.targetLinks[0]!,
        targetLink: {
          ...hostLink,
          source: { kind: 'host' as const },
          activeDeploymentId: 'dep-active',
          machines: [hostMachineId],
          members: [{ machineId: hostMachineId, installationId: 'inst-1', state: 'active' as const }],
        },
      }],
    };
    const pendingReceipt = createDeferred<Awaited<ReturnType<DeploymentReadTransportV1['readReceipt']>>>();
    const pendingHistory = createDeferred<Awaited<ReturnType<DeploymentReadTransportV1['listHistory']>>>();
    const transport: DeploymentReadTransportV1 = {
      listDomains: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      listEnvironments: async () => ({
        ok: true,
        value: { items: [{ environment: detail.environment, title: detail.content.name }], nextCursor: null },
      }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: () => pendingHistory.promise,
      readReceipt: () => pendingReceipt.promise,
    };
    const controller = createDeploymentReadControllerV1({
      scope: {
        serverId: detail.environment.serverId,
        accountId: 'alice',
        projectSourceId: detail.environment.projectSourceId,
      },
      transport,
    });
    try {
      const screen = await renderScreen(
        <DeploymentEnvironmentDetail
          controller={controller}
          environmentId={detail.environment.id}
          demand={{ mounted: true, visible: true, focused: true }}
          accountId="alice"
          serverId={detail.environment.serverId}
          phone={false}
          onOpenReceipt={() => {}}
          deploy={null}
          review={{ pendingId: null, open: () => {}, request: () => {} }}
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(screen.findByTestId('project-deployments.environment.body.loading')).not.toBeNull();
        });
        expect(servicesSpy).toHaveBeenCalledWith(expect.objectContaining({
          serverId: detail.environment.serverId,
          machineId: hostMachineId,
          environmentId: detail.environment.id,
          active: true,
        }));
        expect(automationsSpy).toHaveBeenCalledWith(expect.objectContaining({
          subject: { kind: 'environment', machineId: hostMachineId, environmentId: detail.environment.id },
        }));
      } finally {
        pendingReceipt.resolve({ ok: false, failure: { code: 'not_found', retryable: false } });
        pendingHistory.resolve({ ok: true, value: { ok: true, items: [], nextCursor: null } });
        await screen.unmount();
      }
    } finally {
      servicesSpy.mockRestore();
      automationsSpy.mockRestore();
      controller.retire();
    }
  });
});
