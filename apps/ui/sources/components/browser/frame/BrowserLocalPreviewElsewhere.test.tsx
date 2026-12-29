import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { BrowserLocalServicePreviewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { t } from '@/text';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';

installDisconnectedServerSocketBoundary();
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
// Only the machine network is replaced: the Action front door, its approval policy, the Artifact
// store and the public-link controls all run for real.
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  async () => {
    const { createServerScopedMachineRpcBoundaryMock } =
      await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(transport.rpc);
  },
);
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ renderCustomModals: true }).module;
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { ModalProvider } = await import('@/modal');
const { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } =
  await import('@/sync/api/capabilities/serverFeaturesClient');
const { BrowserLocalPreviewElsewhere, BrowserLocalPreviewPublicLinkControls } =
  await import('./BrowserLocalPreviewElsewhere');

type Rpc = Readonly<{ method: string; payload?: Record<string, unknown> }>;

const target = {
  kind: 'localServicePreview' as const,
  targetId: 'preview-1',
  machineId: 'machine',
  sessionId: 'session-1',
};

let disposeLoader: (() => void) | undefined;
beforeEach(async () => {
  await home.reset();
  transport.rpc.mockReset();
  disposeLoader = await installRealActionExecutorModuleLoader();
});
afterEach(async () => {
  disposeLoader?.();
  disposeLoader = undefined;
  standardCleanup();
  await home.reset();
});

describe('BrowserLocalPreviewPublicLinkControls', () => {
  it('loads public-link features only for a presented Session or managed-service preview', async () => {
    const serverId = await home.addHome({ name: 'Preview Demand Home', serverUrl: 'https://browser-public-link-demand.test',
      accountId: 'owner', currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ features: { localServices: {
      enabled: true, inventory: { enabled: true }, managed: { enabled: true }, launcher: { enabled: true },
      actions: { enabled: true, terminate: { enabled: true } }, preview: { enabled: true }, publicPreview: { enabled: true },
    } } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    transport.rpc.mockImplementation(async (rpc: Rpc) => rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS
      ? { protocolVersion: 1, snapshot: { v: 1, machineId: target.machineId, sessionId: rpc.payload?.sessionId,
        previewId: rpc.payload?.previewId, generatedAt: 1_000, refreshState: 'idle',
        policy: { enabled: true, allowedModes: ['secret_link'] }, exposures: [], diagnostics: [] } }
      : new Promise(() => {}));
    // A signed-in Home reads its authenticated feature projection; either projection is the Home's one feature read.
    const featureReads = () => home.requests.filter(request => request.serverId === serverId
      && (request.path === '/v1/features' || request.path === '/v1/features/authenticated')).length;
    const statusReads = () => transport.rpc.mock.calls.filter(([rpc]: readonly unknown[]) => typeof rpc === 'object' && rpc !== null
      && 'method' in rpc && rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS).length;
    const baseline = featureReads();
    const renderControls = (presented: boolean, previewTarget: BrowserLocalServicePreviewTargetV1, pageShown = true) => <ModalProvider>
      <PluginSurfaceFocusEligibilityProvider active={presented} presentationActive={presented}>
        <BrowserLocalPreviewPublicLinkControls
          target={previewTarget}
          pageShown={pageShown} serviceTitle="web" serverId={serverId} testID="browser-public-demand" />
      </PluginSurfaceFocusEligibilityProvider>
    </ModalProvider>;
    const screen = await renderScreen(renderControls(true, { ...target, sessionId: undefined }));
    try {
      await flushHookEffects({ cycles: 4, turns: 4 });
      expect(featureReads()).toBe(baseline);
      expect(statusReads()).toBe(0);
      // An ended or unreachable page offers no link to it: sharing what cannot open reads wrong.
      await screen.update(renderControls(true, target, false));
      await flushHookEffects({ cycles: 4, turns: 4 });
      expect(screen.findByTestId('browser-public-demand-target:preview-1-create')).toBeNull();
      expect(statusReads()).toBe(0);
      await screen.update(renderControls(true, target));
      await waitForHomeGovernance(() => expect(screen.findByTestId('browser-public-demand-target:preview-1-create')).not.toBeNull());
      expect(featureReads()).toBe(baseline + 1);
      expect(statusReads()).toBe(1);
      await screen.update(renderControls(false, target));
      await act(async () => { deleteServerFeaturesSnapshot({ serverId }); });
      await flushHookEffects({ cycles: 4, turns: 4 });
      expect(featureReads()).toBe(baseline + 1);
      expect(statusReads()).toBe(1);
      await screen.update(renderControls(true, target));
      await waitForHomeGovernance(() => expect(screen.findByTestId('browser-public-demand-target:preview-1-create')).not.toBeNull());
      expect(featureReads()).toBe(baseline + 2);
      expect(statusReads()).toBe(2);
      await screen.update(renderControls(true, { ...target, targetId: 'managed-preview', sessionId: undefined,
        serviceTarget: { kind: 'managed_service', machineId: target.machineId, managedServiceId: 'running-web', cwd: '/workspace/web',
          declaration: { workspaceRefId: 'workspace', selection: { kind: 'manifest', name: 'web' } } } }));
      await waitForHomeGovernance(() => expect(screen.findByTestId('browser-public-demand-target:managed-preview-create')).not.toBeNull());
    } finally {
      await screen.unmount();
    }
  });

  it('waits for the approval its Action requires before a public link is created', async () => {
    const serverId = await home.addHome({
      name: 'Preview Home',
      serverUrl: 'https://browser-public-link-approval.test',
      accountId: 'owner',
      currentAccount: true,
    });
    const features = createRootLayoutFeaturesResponse({
      features: {
        localServices: {
          enabled: true,
          inventory: { enabled: true },
          managed: { enabled: true },
          launcher: { enabled: true },
          actions: { enabled: true, terminate: { enabled: true } },
          preview: { enabled: true },
          publicPreview: { enabled: true },
        },
      },
    });
    primeServerFeaturesSnapshot({
      serverId,
      snapshot: { status: 'ready', features },
    });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    // The person keeps Ask first on creating a public link.
    await home.requireUiApproval(
      serverId,
      'localServices.publicPreview.create',
    );
    const creates: unknown[] = [];
    transport.rpc.mockImplementation(async (rpc: Rpc) => {
      if (
        rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_STATUS
      )
        return {
          protocolVersion: 1,
          snapshot: {
            v: 1,
            machineId: 'machine',
            sessionId: 'session-1',
            previewId: 'preview-1',
            generatedAt: 1_000,
            refreshState: 'idle',
            policy: { enabled: true, allowedModes: ['secret_link'] },
            exposures: [],
            diagnostics: [],
          },
        };
      if (
        rpc.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PUBLIC_PREVIEW_CREATE
      ) {
        creates.push(rpc.payload);
        return new Promise(() => {});
      }
      return new Promise(() => {});
    });
    const screen = await renderScreen(
      <ModalProvider>
        <BrowserLocalPreviewPublicLinkControls
          target={target}
          pageShown
          serviceTitle="web"
          serverId={serverId}
          testID="browser-public-link"
        />
      </ModalProvider>,
    );
    const create = 'browser-public-link-target:preview-1-create';
    await act(async () => {
      await vi.waitFor(() =>
        expect(screen.findByTestId(create)).not.toBeNull(),
      );
    });
    await act(async () => {
      screen.pressByTestId(create);
    });
    await act(async () => {
      await vi.waitFor(() =>
        expect(
          screen.findByTestId('local-service-exposure-sheet:preview-1-commit'),
        ).not.toBeNull(),
      );
    });
    await act(async () => {
      screen.pressByTestId('local-service-exposure-sheet:preview-1-commit');
    });
    // Native product review keeps the create pending before any Machine effect.
    await vi.waitFor(
      () => {
        expect(creates).toHaveLength(0);
        expect(home.artifacts(serverId).list()).toHaveLength(0);
        expect(screen.findByTestId('actions.confirmation-review.decision-reject')).toBeTruthy();
      },
      { timeout: 15_000 },
    );
    const creating = () =>
      screen
        .findAllByTestId('browser-public-link-target:preview-1-create')
        .some((node) => node.props.loading === true);
    // The link stays creating until the person answers its mounted review.
    expect(creating()).toBe(true);
    expect(creates).toHaveLength(0);
    await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
    await waitForHomeGovernance(() => expect(creating()).toBe(false));
    expect(creates).toHaveLength(0);
  });
});

describe('BrowserLocalPreviewElsewhere', () => {
  // The recovery line names a way that exists: sharing is offered only when this Home allows public links.
  it.each([
    [true, 'browserShell.unavailable.previewElsewhere'],
    [false, 'browserShell.unavailable.previewElsewhereSharingOff'],
  ] as const)('qualifies its recovery by Home public-preview availability (enabled: %s)', async (publicPreview, reason) => {
    const serverId = await home.addHome({ name: `Elsewhere Home ${publicPreview}`,
      serverUrl: `https://browser-elsewhere-${publicPreview}.test`, accountId: 'owner', currentAccount: true });
    const features = createRootLayoutFeaturesResponse({ features: { localServices: {
      enabled: true, inventory: { enabled: true }, managed: { enabled: true }, launcher: { enabled: true },
      actions: { enabled: true, terminate: { enabled: true } }, preview: { enabled: true }, publicPreview: { enabled: publicPreview },
    } } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    const screen = await renderScreen(
      <BrowserLocalPreviewElsewhere testID="browser-elsewhere" serviceTitle="web" machineId="machine" serverId={serverId} />,
    );
    try {
      const shownReason = () => screen.findAllByTestId('browser-elsewhere-elsewhere')
        .map(node => node.props.reason).find(value => typeof value === 'string');
      await waitForHomeGovernance(() => expect(shownReason()).toBe(t(reason)));
    } finally {
      await screen.unmount();
    }
  });

  it('says the Machine is offline instead of claiming the service runs there', async () => {
    const serverId = await home.addHome({ name: 'Offline Elsewhere Home', serverUrl: 'https://browser-elsewhere-offline.test',
      accountId: 'owner', currentAccount: true });
    const activeServerId = await home.addHome({ name: 'Active Home', serverUrl: 'https://browser-elsewhere-active.test',
      accountId: 'owner', currentAccount: true });
    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
    const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [
      createMachineFixture({ id: 'awake', active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
        metadata: createMachineMetadataFixture({ displayName: 'Laptop' }) }),
      createMachineFixture({ id: 'asleep', active: false, activeAt: 1, presenceProtocolVersion: 1,
        metadata: createMachineMetadataFixture({ displayName: 'Studio' }) }),
    ]);
    await publishMachineInventoryForTest({ serverId: activeServerId, accountId: 'owner' }, [
      createMachineFixture({ id: 'awake', active: true, activeAt: Date.now(), presenceProtocolVersion: 1,
        metadata: createMachineMetadataFixture({ displayName: 'Other Laptop' }) }),
    ]);
    const screen = await renderScreen(<>
      <BrowserLocalPreviewElsewhere testID="awake" serviceTitle="web" machineId="awake" serverId={serverId} />
      <BrowserLocalPreviewElsewhere testID="asleep" serviceTitle="web" machineId="asleep" serverId={serverId} />
    </>);
    try {
      const title = (testID: string) => screen.findAllByTestId(`${testID}-elsewhere`)
        .map(node => node.props.title).find(value => typeof value === 'string');
      await waitForHomeGovernance(() => expect(title('asleep')).toBe(t('machineProcesses.states.offlineTitle', { machine: 'Studio' })));
      expect(title('awake')).toBe(t('browserShell.unavailable.previewElsewhereTitle', { service: 'web', machine: 'Laptop' }));
    } finally {
      await screen.unmount();
    }
  });
});
