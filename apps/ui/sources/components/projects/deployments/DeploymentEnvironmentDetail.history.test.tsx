import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTION_OPERATION_RPC_METHODS_V2,
  projectActionOperationListSnapshotV1,
  type ActionOperationSnapshotV1,
} from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { readMountedCollectionFilter } from '@/dev/testkit/harness/collectionFilterDriver';
import {
  createDeploymentReadControllerV1,
  projectOpenedDeploymentHistoryEntryV1,
  type DeploymentHistoryQueryV1,
} from '@happier-dev/deployments';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentEnvironmentHeaderV1,
  createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
  act,
  createAnsweredMachineFixture,
  createMachineMetadataFixture,
  renderScreen,
  standardCleanup,
  waitForTestEvent,
} from '@/dev/testkit';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
const routerMock = await vi.hoisted(async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock(),
);
vi.mock('expo-router', () => routerMock.module);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
    }).module,
);
// The exact controller RPC is the network boundary; its protocol reader stays real.
const machineRpc = vi.hoisted(() => vi.fn(async (_request: { method: string; machineId: string; payload: unknown }): Promise<unknown> => {
  throw new Error('controller_unavailable');
}));
vi.mock(
  '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc',
  () => ({ machineRpcWithServerScope: machineRpc }),
);
// Render-count probe only: the real glyph still renders; each row draws exactly one, so its renders are the row's.
const glyphRenders = vi.hoisted(() => new Map<string, number>());
vi.mock('@/components/work/status/WorkStatusGlyph', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/components/work/status/WorkStatusGlyph')
    >();
  const Real = actual.WorkStatusGlyph;
  function CountingWorkStatusGlyph(props: React.ComponentProps<typeof Real>) {
    const key = String(props.testIDSuffix ?? '');
    glyphRenders.set(key, (glyphRenders.get(key) ?? 0) + 1);
    return <Real {...props} />;
  }
  return { ...actual, WorkStatusGlyph: CountingWorkStatusGlyph };
});
afterEach(standardCleanup);

const { DeploymentEnvironmentDetail } =
  await import('./DeploymentEnvironmentDetail');
const { PresentedDetailNavigationProvider } =
  await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { AccountNoticeInvestigationBoundary } =
  await import('@/hooks/inbox/AccountNoticeInvestigationProvider');

const scope = {
  serverId: 'home',
  accountId: 'account-owner',
  projectSourceId: 'source-app',
};
const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
const shown = { mounted: true, visible: true, focused: true };
const noReview = { pendingId: null, request: () => {}, open: () => {} };

function receipts(environmentId: string) {
  return ['one', 'two', 'three'].map((id, index) =>
    createDeploymentReceiptHeaderV1({
      id: `receipt-${id}`,
      environmentId,
      state: index === 0 ? 'failed' : 'succeeded',
      requestedByAccountId: index === 1 ? scope.accountId : 'account-other',
    }),
  );
}

async function renderHistory(
  listHistory: (query: DeploymentHistoryQueryV1) => unknown,
  tab: 'history' | 'overview' = 'history',
  lifetime?: ServerAccountScopeLifetime,
  detail: DeploymentEnvironmentDetailV1 = createDeploymentEnvironmentDetailV1(),
) {
  const controller = createDeploymentReadControllerV1({
    scope,
    transport: {
      listEnvironments: async () => ({
        ok: true,
        value: { items: [], nextCursor: null },
      }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async (_scope, _environmentId, query) => ({
        ok: true,
        value: listHistory(query),
      }),
      readReceipt: async () => ({
        ok: true,
        value: createDeploymentReceiptDetailV1(),
      }),
    },
  });
  const opened: string[] = [];
  let rerenderParent: () => void = () => {};
  // The real parent passes a fresh closure on each of its renders (ProjectDeploymentsBody).
  function Parent() {
    const [, setTick] = React.useState(0);
    rerenderParent = () => setTick((tick) => tick + 1);
    return (
      <AccountNoticeInvestigationBoundary>
        <PresentedDetailNavigationProvider>
          <DeploymentEnvironmentDetail
            controller={controller}
            environmentId={detail.environment.id}
            demand={shown}
            accountId={scope.accountId}
            serverId="home"
            lifetime={lifetime}
            phone={false}
            deploy={null}
            review={noReview}
            onOpenReceipt={(id) => {
              opened.push(id);
            }}
            destination={{ tab, section: null }}
          />
        </PresentedDetailNavigationProvider>
      </AccountNoticeInvestigationBoundary>
    );
  }
  const screen = await renderScreen(<Parent />);
  const settle = async (testID: string, present = true) => {
    await act(async () => {
      await Promise.race([
        waitForTestEvent(
          screen.subscribe,
          () => screen.findByTestId(testID),
          (node) => (node !== null) === present,
        ),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
    });
    return screen.findByTestId(testID);
  };
  return {
    screen,
    controller,
    settle,
    opened,
    detail,
    rerenderParent: () =>
      act(async () => {
        rerenderParent();
      }),
  };
}

function seedViewerInventory(machines: Machine[]) {
  const { machineListByServerId, machineListStatusByServerId } = storage.getState();
  storage.setState({
    machineListByServerId: { ...machineListByServerId, [scope.serverId]: machines },
    machineListStatusByServerId: { ...machineListStatusByServerId, [scope.serverId]: 'idle' },
  });
  return () => storage.setState({ machineListByServerId, machineListStatusByServerId });
}

describe('Environment → History', () => {
  it('keeps Team deployment history readable when another Account’s Computers are outside the viewer’s inventory', async () => {
    const ownMachine = createAnsweredMachineFixture({ id: 'my-computer', activeAt: Date.now() });
    const restoreInventory = seedViewerInventory([ownMachine]);
    const teamEnvironment = createDeploymentEnvironmentDetailV1();
    const [target] = teamEnvironment.targetLinks;
    const detail = createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({
        owner: { kind: 'team', teamId: 'team-shared' },
        createdByAccountId: 'account-other',
        controllerMachineId: 'their-controller',
      }),
      targetLinks: [{ ...target!, targetLink: { ...target!.targetLink, machines: ['their-member'],
        members: [{ machineId: 'their-member', installationId: 'their-installation', state: 'active' }] } }],
    });
    machineRpc.mockClear();
    const view = await renderHistory(() => ({ ok: true, items: receipts(detail.environment.id), nextCursor: null }), 'history', lifetime, detail);
    try {
      expect(await view.settle('project-deployments.receipt.row.receipt-two')).not.toBeNull();
      expect.soft(machineRpc).not.toHaveBeenCalled();
      expect(view.screen.findByTestId('project-deployments.environment.history.error')).toBeNull();
    } finally { await view.screen.unmount(); view.controller.retire(); restoreInventory(); }
  });

  it('keeps Home receipts visible without a retry error when the viewer’s own Computer is offline', async () => {
    const offline = createAnsweredMachineFixture({ id: 'machine-a', active: false, activeAt: Date.now() });
    const restoreInventory = seedViewerInventory([offline]);
    const { environment } = createDeploymentEnvironmentDetailV1();
    machineRpc.mockClear();
    const view = await renderHistory(() => ({ ok: true, items: receipts(environment.id), nextCursor: null }), 'history', lifetime);
    try {
      expect(await view.settle('project-deployments.receipt.row.receipt-two')).not.toBeNull();
      expect(machineRpc).not.toHaveBeenCalled();
      expect(view.screen.findByTestId('project-deployments.environment.history.error.retry')).toBeNull();
      expect(view.screen.findByTestId('project-deployments.environment.history.error')).toBeNull();
    } finally { await view.screen.unmount(); view.controller.retire(); restoreInventory(); }
  });

  it('keeps Retry for partial Home receipts even when the viewer’s Computer is offline', async () => {
    const offline = createAnsweredMachineFixture({ id: 'machine-a', active: false, activeAt: Date.now() });
    const restoreInventory = seedViewerInventory([offline]);
    const { environment } = createDeploymentEnvironmentDetailV1();
    const view = await renderHistory(() => ({
      ok: true, items: receipts(environment.id), nextCursor: null, coverage: 'partial',
    }), 'history', lifetime);
    try {
      expect(await view.settle('project-deployments.receipt.row.receipt-two')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.environment.history.error.retry')).not.toBeNull();
    } finally { await view.screen.unmount(); view.controller.retire(); restoreInventory(); }
  });

  it('shows a completed restore from the Computer when History opens after the restore sheet is gone', async () => {
    const { environment } = createDeploymentEnvironmentDetailV1();
    const now = Date.now();
    const restoreInventory = seedViewerInventory([createAnsweredMachineFixture({ id: 'machine-a', activeAt: now })]);
    const restored: ActionOperationSnapshotV1 = {
      version: 1, revision: 3, operationId: 'restore-completed', actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
      state: 'succeeded', title: 'Restore a backup', scope: { accountId: scope.accountId, machineId: 'machine-a' },
      domainRef: { kind: 'deploymentEnvironment', serverId: scope.serverId, environmentId: environment.id },
      createdAt: now - 100, startedAt: now - 90, settledAt: now - 50, cancellation: 'unsupported',
      result: { kind: 'restored', verified: true, nextAction: 'none', evidence: {} },
    };
    const prepared: ActionOperationSnapshotV1 = {
      ...restored, operationId: 'restore-prepared',
      result: { kind: 'prepared', operationId: 'restore-prepared', evidence: {} },
    };
    const operations = [restored, prepared];
    machineRpc.mockImplementation(async ({ method, machineId, payload }) => {
      if (machineId !== 'machine-a') throw new Error('controller_unavailable');
      if (method === ACTION_OPERATION_RPC_METHODS_V2.list) {
        return { items: operations.map(projectActionOperationListSnapshotV1), nextCursor: null };
      }
      if (method === ACTION_OPERATION_RPC_METHODS_V2.get) {
        const operation = operations.find(candidate => candidate.operationId === (payload as { operationId: string }).operationId);
        if (operation) return { kind: 'found', operation };
      }
      throw new Error('controller_unavailable');
    });
    const view = await renderHistory(() => ({ ok: true, items: receipts(environment.id), nextCursor: null }), 'history', lifetime);
    try {
      expect(await view.settle('project-deployments.receipt.row.receipt-two')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.history.restore.restore-completed')).not.toBeNull();
      expect(view.screen.findByTestId('project-deployments.history.restore.restore-prepared')).toBeNull();
    } finally { machineRpc.mockReset(); await view.screen.unmount(); view.controller.retire(); restoreInventory(); }
  });
  it.each(['history', 'overview'] as const)('names the removed server in %s', async tab => {
    const detail = createDeploymentEnvironmentDetailV1();
    const base = createDeploymentReceiptDetailV1();
    const member = { machineId: 'former-server', installationId: 'former-install' };
    const deployment = { ...base.deployment, environmentId: detail.environment.id, operation: 'teardown' as const,
      state: 'succeeded' as const };
    const receipt = createDeploymentReceiptDetailV1({ deployment,
      content: { ...base.content, machines: ['machine-a', member.machineId], machineResults: [], images: [], steps: [],
        teardown: { reason: 'manual', targetLinkRevision: 1, machines: [member], resources: [],
          proofs: [{ ...member, step: 'verify', state: 'succeeded', resources: [] }] },
      },
    });
    const restoreInventory = seedViewerInventory([createAnsweredMachineFixture({
      id: member.machineId, activeAt: Date.now(), metadata: createMachineMetadataFixture({ host: 'Former server' }),
    })]);
    const entry = projectOpenedDeploymentHistoryEntryV1(receipt, 'Manage servers');
    const view = await renderHistory(() => ({ ok: true, items: [entry], nextCursor: null }), tab, lifetime, detail);
    try {
      expect(await view.settle(`project-deployments.receipt.row.${deployment.id}`)).not.toBeNull();
      expect(view.screen.getTextContent()).toContain('Removed Former server');
    } finally { await view.screen.unmount(); view.controller.retire(); restoreInventory(); }
  });

  it('requests only the History tab page when opened directly', async () => {
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    const queries: DeploymentHistoryQueryV1[] = [];
    const view = await renderHistory(query => {
      queries.push(query);
      return { items: receipts(environmentId), nextCursor: null };
    });
    try {
      expect(await view.settle('project-deployments.environment.history')).not.toBeNull();
      expect(queries.map(query => query.attemptsOnly === true)).toEqual([false]);
    } finally { await view.screen.unmount(); view.controller.retire(); }
  });

  it('bounds non-History Overview history fetch with a finite limit instead of an unbounded 500-row read', async () => {
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    const queries: DeploymentHistoryQueryV1[] = [];
    const view = await renderHistory(query => {
      queries.push(query);
      return { items: receipts(environmentId), nextCursor: 'cursor-older-page' };
    }, 'overview');
    try {
      expect(await view.settle('project-deployments.receipt.row.receipt-two')).not.toBeNull();
      expect(queries).toHaveLength(1);
      expect(queries[0]).toEqual({ attemptsOnly: true, limit: 25 });
    } finally { await view.screen.unmount(); view.controller.retire(); }
  });

  it('a row older than a day says the same day count as its day group', async () => {
    const { t } = await import('@/text');
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    // 01:00 now, settled 5 days and 2 hours earlier at 23:00: five whole days elapsed, but six calendar days back.
    const now = new Date(2026, 10, 8, 1, 0, 0).getTime();
    const settled = now - (5 * 24 + 2) * 60 * 60 * 1000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const items = [{ ...createDeploymentReceiptHeaderV1({ id: 'receipt-old', environmentId, state: 'succeeded',
      requestedAtMs: settled - 2, startedAtMs: settled - 1, settledAtMs: settled }) }];
    const { screen, controller, settle } = await renderHistory(() => ({ ok: true, items, nextCursor: null }));
    try {
      const row = await settle('project-deployments.receipt.row.receipt-old');
      expect(row).not.toBeNull();
      const group = screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('project-deployments.environment.history.day.') && typeof node.props.title === 'string')[0]!;
      expect(group.props.title).toBe(t('sessionHistory.daysAgo', { count: 6 }));
      expect(row?.findAll(node => node.props.children === group.props.title).length).toBeGreaterThan(0);
    } finally { vi.useRealTimers(); await screen.unmount(); controller.retire(); }
  });

  it('leads each row with what the operation did to which version, groups rows by day, and rows are buttons', async () => {
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    const source = { kind: 'repository' as const, sha: 'c'.repeat(40) };
    const day = 24 * 60 * 60 * 1000;
    // The same revision, rolled back to today and deployed two days ago: the titles must still tell them apart.
    const now = Date.now();
    const items = [
      { ...createDeploymentReceiptHeaderV1({ id: 'receipt-rollback', environmentId, operation: 'rollback', state: 'succeeded',
        requestedAtMs: now - 3_000, startedAtMs: now - 2_000, settledAtMs: now - 1_000 }), source },
      { ...createDeploymentReceiptHeaderV1({ id: 'receipt-skipped', environmentId, state: 'skipped',
        requestedAtMs: now - 4_000, startedAtMs: undefined, settledAtMs: now - 3_000 }), source: { ...source, sha: 'b'.repeat(40) } },
      { ...createDeploymentReceiptHeaderV1({ id: 'receipt-deploy', environmentId, operation: 'deploy', state: 'succeeded',
        requestedAtMs: now - 2 * day, startedAtMs: now - 2 * day + 1, settledAtMs: now - 2 * day + 2 }), source },
    ];
    const { screen, controller, settle } = await renderHistory(() => ({ ok: true, items, nextCursor: null }));
    try {
      expect(await settle('project-deployments.receipt.row.receipt-deploy')).not.toBeNull();
      const row = (id: string) => screen.findAll(node => node.props.testID === `project-deployments.receipt.row.${id}`
        && typeof node.props.title === 'string')[0]!;
      const rollback = row('receipt-rollback').props;
      const deploy = row('receipt-deploy').props;
      expect(rollback.title).toContain('ccccccc');
      expect(deploy.title).toContain('ccccccc');
      expect(rollback.title).not.toBe(deploy.title);
      expect(rollback.accessibilityRole).toBe('button');
      expect(row('receipt-skipped').props.title).toMatch(/skipped bbbbbbb.*newer deployment replaced/i);
      // Two days, two groups, newest first.
      const groups = screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('project-deployments.environment.history.day.') && typeof node.props.title === 'string');
      expect(groups.map(group => group.props.testID)).toHaveLength(2);
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('a failed or running row shows its compact step strip; a settled success keeps the single glyph (dHist)', async () => {
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    const now = Date.now();
    const steps = [
      { id: 'build', label: 'Build', state: 'succeeded' as const },
      { id: 'rollout', label: 'Roll out', state: 'failed' as const },
      { id: 'route', label: 'Route', state: 'skipped' as const },
    ];
    const items = [
      { ...createDeploymentReceiptHeaderV1({ id: 'receipt-failed', environmentId, state: 'failed',
        requestedAtMs: now - 3_000, startedAtMs: now - 2_000, settledAtMs: now - 1_000 }), steps },
      { ...createDeploymentReceiptHeaderV1({ id: 'receipt-ok', environmentId, state: 'succeeded',
        requestedAtMs: now - 6_000, startedAtMs: now - 5_000, settledAtMs: now - 4_000 }),
        steps: steps.map(step => ({ ...step, state: 'succeeded' as const })) },
    ];
    const { screen, controller, settle } = await renderHistory(() => ({ ok: true, items, nextCursor: null }));
    try {
      expect(await settle('project-deployments.receipt.row.receipt-failed.steps')).not.toBeNull();
      expect(screen.findByTestId('project-deployments.receipt.row.receipt-ok.steps')).toBeNull();
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('a failed row says its whole reason; no line limit cuts what to do next', async () => {
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    const now = Date.now();
    const failure = { code: 'deployment_health_check_failed', phase: 'activate' as const };
    const receipt = { ...createDeploymentReceiptHeaderV1({ id: 'receipt-failed', environmentId, state: 'failed',
      requestedAtMs: now - 3_000, startedAtMs: now - 2_000, settledAtMs: now - 1_000 }), title: 'fix: menu', failure };
    const { deploymentHistoryLead } = await import('./deploymentPresentation');
    const reason = deploymentHistoryLead(receipt, failure)!.text;
    const { screen, controller, settle } = await renderHistory(() => ({ ok: true, items: [receipt], nextCursor: null }));
    try {
      const row = await settle('project-deployments.receipt.row.receipt-failed');
      const holding = row!.findAll(node => node.children.includes(reason));
      expect(holding.length).toBeGreaterThan(0);
      for (let node = holding[0]!.parent; node && node !== row; node = node.parent) {
        expect(node.props.numberOfLines ?? 0).toBe(0);
      }
    } finally { await screen.unmount(); controller.retire(); }
  });

  it('unrelated parent renders redraw 0 unchanged receipt rows, and a row still opens its own receipt', async () => {
    const { screen, controller, settle, opened, detail, rerenderParent } =
      await renderHistory(() => ({
        ok: true,
        items: receipts(createDeploymentEnvironmentDetailV1().environment.id),
        nextCursor: null,
      }));
    try {
      expect(
        await settle('project-deployments.receipt.row.receipt-three'),
      ).not.toBeNull();
      glyphRenders.clear();
      for (let arrival = 0; arrival < 3; arrival += 1) await rerenderParent();
      expect(
        [...glyphRenders.entries()].filter(([key]) =>
          key.startsWith('deployment-receipt-'),
        ),
      ).toEqual([]);
      await screen.pressByTestIdAsync(
        'project-deployments.receipt.row.receipt-two',
      );
      expect(opened).toEqual(['receipt-two']);
      expect(detail.environment.id).toBeTruthy();
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('narrows by outcome in one press, at the read owner, and All returns every deploy', async () => {
    const queries: DeploymentHistoryQueryV1[] = [];
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    const { screen, controller, settle } = await renderHistory((query) => {
      queries.push(query);
      const match = receipts(environmentId).filter(
        (receipt) => query.state === undefined || receipt.state === query.state,
      );
      return { ok: true, items: match, nextCursor: null };
    });
    try {
      expect(await settle('project-deployments.receipt.row.receipt-two')).not.toBeNull();
      await screen.pressByTestIdAsync('project-deployments.history.outcome:failed');
      expect(await settle('project-deployments.receipt.row.receipt-two', false)).toBeNull();
      expect(screen.findByTestId('project-deployments.receipt.row.receipt-one')).not.toBeNull();
      expect(queries.at(-1)).toEqual(expect.objectContaining({ state: 'failed' }));
      await screen.pressByTestIdAsync('project-deployments.history.outcome:all');
      expect(await settle('project-deployments.receipt.row.receipt-two')).not.toBeNull();
    } finally {
      await screen.unmount();
      controller.retire();
    }
  });

  it('narrows at the read owner by state, started by and operation, and Clear returns every deploy', async () => {
    const queries: DeploymentHistoryQueryV1[] = [];
    const environmentId = createDeploymentEnvironmentDetailV1().environment.id;
    const { screen, controller, settle } = await renderHistory((query) => {
      queries.push(query);
      const match = receipts(environmentId).filter(
        (receipt) =>
          (query.state === undefined || receipt.state === query.state) &&
          (query.actorAccountId === undefined ||
            receipt.requestedByAccountId === query.actorAccountId) &&
          (query.operation === undefined ||
            receipt.operation === query.operation),
      );
      return { ok: true, items: match, nextCursor: null };
    });
    // The editor is a positioned popover; its placement listens to the browser window (a platform boundary).
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    try {
      expect(
        await settle('project-deployments.receipt.row.receipt-two'),
      ).not.toBeNull();
      const editor = () =>
        readMountedCollectionFilter(screen.root, 'project-deployments.history-filter-open');
      expect(
        (editor().model.availableFields as readonly { id: string }[]).map(
          (field) => field.id,
        ),
      ).toEqual(['state', 'actorAccountId', 'operation']);
      await act(async () => {
        editor().onChange({
          type: 'add',
          condition: { fieldId: 'state', operator: 'is', values: ['failed'] },
        });
      });
      expect(
        await settle('project-deployments.receipt.row.receipt-two', false),
      ).toBeNull();
      expect(
        screen.findByTestId('project-deployments.receipt.row.receipt-one'),
      ).not.toBeNull();
      expect(queries.at(-1)).toEqual(
        expect.objectContaining({ state: 'failed' }),
      );
      // The outcome segment states Failed, so it is not repeated as a token.
      expect(
        screen.findByTestId('project-deployments.history-filter-token:state'),
      ).toBeNull();
      expect(
        screen.findByTestId('project-deployments.history.outcome:failed')?.props.accessibilityState,
      ).toEqual(expect.objectContaining({ checked: true }));

      // Failed and started by you match nothing: one inline line with Clear, never the unfiltered empty state.
      await act(async () => {
        editor().onChange({
          type: 'add',
          condition: {
            fieldId: 'actorAccountId',
            operator: 'is',
            values: [scope.accountId],
          },
        });
      });
      expect(queries.at(-1)).toEqual(
        expect.objectContaining({
          state: 'failed',
          actorAccountId: scope.accountId,
        }),
      );
      expect(
        await settle('project-deployments.environment.history.filteredEmpty'),
      ).not.toBeNull();
      expect(
        screen.findByTestId('project-deployments.environment.history.empty'),
      ).toBeNull();

      await screen.pressByTestIdAsync(
        'project-deployments.environment.history.clear',
      );
      expect(
        await settle('project-deployments.receipt.row.receipt-two'),
      ).not.toBeNull();
      // Back to every deploy: the unnarrowed page is the read owner's already-held entry, so no new request is owed.
    } finally {
      // Unmount first: the closing popover still reads the stubbed window.
      await screen.unmount();
      controller.retire();
      vi.unstubAllGlobals();
    }
  });
});
