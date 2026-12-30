import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkflowRunListRequestV1Schema, WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
  await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { Modal } = await import('@/modal');
const { MachineSharedWorkflowRunsSection } = await import('./MachineSharedWorkflowRunsSection');

const initialState = storage.getState();
const applied = getAppliedActiveServerSnapshot();
const appliedAvailable = isAppliedActiveServerRuntimeAvailable();
afterEach(async () => {
  standardCleanup();
  await home.reset();
  storage.setState(initialState);
  publishAppliedActiveServerSnapshot(applied, appliedAvailable);
});

it('shows an accepted Stop while the shared Workflow is still running', async () => {
  const accountId = 'machine-owner';
  const serverId = await home.addHome({ name: 'Home', serverUrl: 'https://shared-run-list.test',
    serverIdentityId: 'srv_shared_runs', accountId, currentAccount: true });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  storage.setState({ profileScope: { serverId, accountId } });
  home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });

  const lifetime = captureActiveServerAccountScopeLifetime();
  expect(lifetime?.scope).toEqual({ serverId, accountId });
  vi.mocked(Modal.confirm).mockResolvedValue(true);
  const route = '/v3/automations/runs/workflow-storage';
  const pending = createDeferred<void>();
  const createdAt = new Date().toISOString();
  let laterPage = false;
  let settled = false;
  home.answer(serverId, route, { select: async input => {
    if (input && typeof input === 'object' && 'operation' in input && input.operation === 'cancel') {
      expect(input).toMatchObject({ runId: 'workflow-shared', machineId: 'machine-one' });
      await pending.promise;
      return { body: { intent: 'cancel_requested' } };
    }
    const request = WorkflowRunListRequestV1Schema.parse(
      input && typeof input === 'object' && 'request' in input ? input.request : undefined,
    );
    expect(request).toMatchObject({ machineId: 'machine-one', projection: 'machine_control' });
    const firstPage = request.cursor === undefined;
    const showNewerRun = laterPage && firstPage && !settled;
    return { body: WorkflowRunListResultV1Schema.parse({
      projection: 'machine_control',
      runs: [],
      metadataByRunId: {},
      machineRuns: settled ? [] : [{
        id: showNewerRun ? 'newer-workflow' : 'workflow-shared',
        ownerAccountId: 'other-account',
        createdAt,
        state: 'running',
      }],
      ...(showNewerRun ? { nextCursor: 'later-page' } : {}),
    }) };
  } });

  const section = (refreshKey: number) => <MachineSharedWorkflowRunsSection machineId="machine-one"
    lifetime={lifetime} refreshKey={refreshKey} />;
  const screen = await renderScreen(section(0));
  const stopId = 'machine-shared-run-stop:workflow-shared';
  await vi.waitFor(() => expect(screen.findByTestId(stopId)).toBeTruthy());
  await act(async () => { screen.pressByTestId(stopId); });
  await vi.waitFor(() => expect(home.requestsFor(route).map(request => request.input)).toContainEqual(
    { operation: 'cancel', runId: 'workflow-shared', machineId: 'machine-one', expectedRevision: 0 },
  ));
  await act(async () => { pending.resolve(); });
  await vi.waitFor(() => expect(home.requestsFor(route)).toHaveLength(3));
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('workflows.run.stopping'));
  expect(screen.findByTestId(stopId)?.props.disabled).toBe(true);

  laterPage = true;
  await screen.update(section(1));
  await vi.waitFor(() => expect(screen.findByTestId('machine-shared-runs-more')).toBeTruthy());
  expect(screen.findByTestId(stopId)).toBeNull();
  await act(async () => { screen.pressByTestId('machine-shared-runs-more'); });
  await vi.waitFor(() => expect(screen.findByTestId(stopId)?.props.disabled).toBe(true));
  expect(screen.getTextContent()).toContain('workflows.run.stopping');

  settled = true;
  await screen.update(section(2));
  await vi.waitFor(() => expect(screen.findByTestId(stopId)).toBeNull());
});
