// @vitest-environment jsdom
import * as React from 'react';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import {
  createDeploymentEnvironmentDetailV1,
  createDeploymentReceiptDetailV1,
} from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { act, createMachineFixture, createMachineMetadataFixture, standardCleanup } from '@/dev/testkit';
import { renderAccountScreen } from '@/dev/testkit/render/renderAccountScreen';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/utils/web/reactDomCjs', async () =>
  (
    await import('@/dev/testkit/mocks/reactDomCjs')
  ).createReactDomCjsRendererMock(),
);
vi.mock('@/utils/web/radixCjs', async () =>
  (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock(),
);
const router = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => router.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      confirmResult: true,
      renderCustomModals: true,
    }).module,
);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DeploymentReceiptDetail } = await import('./DeploymentReceiptDetail');
const { Modal } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storage');

describe('removal receipt title (PAGE-ACCEPT-176 R21-D4)', () => {
  beforeEach(async () => {
    await homes.reset();
  });
  afterEach(async () => {
    Modal.hideAll();
    await standardCleanup();
  });

  it.each([
    ['Team Wiki', 'Team Wiki Production removed', false],
    [null, 'Production removed', false],
    ['Team Wiki', 'Removed North', true],
  ] as const)(
    'names what it removed (project %s), never the commit it last ran',
    async (projectName, expected, keptServing) => {
      const serverId = await homes.addHome({
        name: 'Home',
        serverUrl: 'https://removal-title.test',
        serverIdentityId: `srv_${'a'.repeat(32)}`,
        accountId: 'account-owner',
        currentAccount: true,
      });
      storage.getState().applyMachines([
        createMachineFixture({ id: 'machine-a', metadata: createMachineMetadataFixture({ host: 'North' }) }),
        createMachineFixture({ id: 'machine-b', metadata: createMachineMetadataFixture({ host: 'South' }) }),
      ], true, { sourceServerId: serverId });
      const base = createDeploymentReceiptDetailV1();
      const receipt = createDeploymentReceiptDetailV1({
        deployment: {
          ...base.deployment,
          operation: 'teardown',
          state: 'succeeded',
        },
        content: {
          ...base.content,
          // The stored teardown envelope records both pre-removal servers but proves removal only on North.
          machines: keptServing ? ['machine-b', 'machine-a'] : ['machine-a'],
          buildMachineId: 'machine-a',
          images: [],
          machineResults: [],
          steps: [],
          teardown: {
            reason: 'manual',
            targetLinkRevision: 1,
            machines: [{ machineId: 'machine-a', installationId: 'installation-a' }],
            resources: [],
            proofs: [
              { step: 'removeTarget', machineId: 'machine-a', installationId: 'installation-a', state: 'succeeded', resources: [] },
              { step: 'verify', machineId: 'machine-a', installationId: 'installation-a', state: 'succeeded', resources: [] },
            ],
          },
        },
      });
      const environment = createDeploymentEnvironmentDetailV1({
        environment: createDeploymentEnvironmentHeaderV1({ serverId }),
      });
      const named = {
        ...environment,
        content: { ...environment.content, name: 'Production' },
      };
      const controller = createDeploymentReadControllerV1({
        scope: { serverId, accountId: 'account-owner' },
        transport: {
          listEnvironments: async () => ({
            ok: true,
            value: { items: [], nextCursor: null },
          }),
          readEnvironment: async () => ({ ok: true, value: named }),
          listHistory: async () => ({
            ok: true,
            value: { ok: true, items: [], nextCursor: null },
          }),
          readReceipt: async () => ({ ok: true, value: receipt }),
        },
      });
      try {
        // The removed Environment is no longer in the Project's list, so the page passes no name of its own.
        const screen = await renderAccountScreen(
          <DeploymentReceiptDetail
            controller={controller}
            environmentId={receipt.deployment.environmentId}
            deploymentId={receipt.deployment.id}
            environmentName={null}
            projectName={projectName}
            demand={{ mounted: true, visible: true, focused: true }}
            accountId="account-owner"
            serverId={serverId}
            readLogs={null}
            onBack={() => {}}
            rollback={null}
            cancel={null}
            deploy={null}
            phone={false}
            linkPath={null}
            review={{ pendingId: null, request() {}, open() {} }}
            onOpenReceipt={() => {}}
          />,
        );
        await waitForHomeGovernance(async () => {
          await act(async () => {});
          const header = screen.findByTestId(
            'project-deployments.receipt.header',
          );
          expect(header, screen.getTextContent()).not.toBeNull();
        });
        expect.soft(screen.findAllByProps({ testID: 'project-deployments.receipt.header', title: expected }).length,
          screen.getTextContent()).toBeGreaterThan(0);
        expect(screen.getTextContent()).not.toMatch(/Removed [0-9a-f]{7}/);
        // Its settled steps read in words, from the removal's own signed proofs.
        const steps = screen.findByTestId('project-deployments.receipt.steps');
        expect(steps, screen.getTextContent()).not.toBeNull();
        const stepsText = screen.getTextContent(steps!);
        expect(stepsText).toContain('North');
        if (keptServing) expect(stepsText).not.toContain('South');
        expect(screen.getTextContent()).toContain('Stopped and removed its services');
        expect(screen.getTextContent()).toContain('Checked what was removed and what was kept');
      } finally {
        controller.retire();
      }
    },
  );

  it.each([false, true])('attributes same-named volumes to their Machines (reverse proofs: %s)', async reverse => {
    const accountId = 'account-owner';
    const serverId = await homes.addHome({
      name: 'Home', serverUrl: 'https://removal-volumes.test',
      serverIdentityId: `srv_${'a'.repeat(32)}`, accountId, currentAccount: true,
    });
    const members = [
      { machineId: 'machine-a', installationId: 'installation-a' },
      { machineId: 'machine-b', installationId: 'installation-b' },
    ];
    const names = ['North', 'South'];
    storage.getState().applyMachines(members.map(({ machineId }, index) => createMachineFixture({
      id: machineId, metadata: createMachineMetadataFixture({ host: names[index] }),
    })), true, { sourceServerId: serverId });
    const base = createDeploymentReceiptDetailV1();
    const volume = 'app_data';
    const proofs = members.map((member, index) => ({
      ...member, step: 'verify' as const, state: 'succeeded' as const,
      resources: [{ resourceId: volume, disposition: index === 0 ? 'absent' as const : 'retained' as const }],
    }));
    const receipt = createDeploymentReceiptDetailV1({
      deployment: { ...base.deployment, operation: 'teardown', state: 'succeeded' },
      content: { ...base.content, machines: members.map(member => member.machineId), teardown: {
        reason: 'manual', targetLinkRevision: 1, machines: members,
        resources: members.map(({ machineId }, index) => ({
          machineId, id: volume, kind: 'data', ownership: 'owned', disposition: index === 0 ? 'remove' : 'retain',
        })),
        proofs: reverse ? [...proofs].reverse() : proofs,
      } },
    });
    const controller = createDeploymentReadControllerV1({
      scope: { serverId, accountId },
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: createDeploymentEnvironmentDetailV1() }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      },
    });
    try {
      const screen = await renderAccountScreen(
        <DeploymentReceiptDetail controller={controller} environmentId={receipt.deployment.environmentId}
          deploymentId={receipt.deployment.id} environmentName="Production" accountId={accountId} serverId={serverId}
          demand={{ mounted: true, visible: true, focused: true }} readLogs={null} onBack={() => {}}
          rollback={null} cancel={null} deploy={null} phone={false} linkPath={null}
          review={{ pendingId: null, request() {}, open() {} }} onOpenReceipt={() => {}} />,
      );
      const rowId = 'project-deployments.receipt.outcome.removed.row';
      await waitForHomeGovernance(() => expect(screen.findByTestId(rowId)).not.toBeNull());
      const subtitle = screen.findAll(node => node.props.testID === rowId && typeof node.props.subtitle === 'string')[0]?.props.subtitle;
      const [deleted, kept] = String(subtitle).split('\n');
      expect(kept, subtitle).toMatch(/^Kept /);
      expect(deleted).toMatch(/^Deleted .*app_data.*North/);
      expect(deleted).not.toContain('South');
      expect(kept).toMatch(/^Kept .*app_data.*South/);
      expect(kept).not.toContain('North');
    } finally { controller.retire(); }
  });
});
