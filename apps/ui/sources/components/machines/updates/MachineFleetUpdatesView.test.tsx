import * as React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('socket.io-client', async importOriginal =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, createActionAutomationHttpPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { MachineSetupEffectPlanV1Schema } from '@happier-dev/protocol/machines/setup/machineRecipeV1';

import {
  createDeferred,
  createMachineFixture,
  findTestInstanceByTypeWithProps,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installMachinesSettingsCommonModuleMocks } from '@/components/settings/machines/machinesSettingsTestHelpers';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { t } from '@/text';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';

const router = createExpoRouterMock();
installMachinesSettingsCommonModuleMocks({ router: () => router.module });
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { actionOperationStore } = await import('@/sync/domains/actionOperations/actionOperationStore');
const { publishActionOperationObservation } = await import('@/sync/domains/actionOperations/actionOperationRuntime');
const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { storage } = await import('@/sync/domains/state/storageStore');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { Modal } = await import('@/modal');
const { MachineFleetUpdatesView } = await import('./MachineFleetUpdatesView');
const baseline = storage.getState();
afterEach(async () => {
  standardCleanup();
  router.spies.push.mockClear();
  actionOperationStore.reset();
  await homes.reset();
  storage.setState(baseline, true);
});

it.each(['run now', 'run after an additional review', 'save for later', 'conflicting save'] as const)('settles a fleet rollout when choosing %s', async (choice) => {
  const saving = choice === 'save for later' || choice === 'conflicting save';
  const target = choice === 'conflicting save' ? 'conflict' : choice === 'save for later' ? 'save' : choice === 'run now' ? 'run' : 'review';
  const homeId = `srv_fleet_update_${target}`;
  const accountId = `fleet-${target}-owner`;
  const machineId = 'fleet-machine';
  const operationId = 'fleet-update-operation';
  const actionId = 'machines.setup.updates.rollout';
  const serverId = await homes.addHome({
    name: 'Fleet update', serverUrl: `https://fleet-updates-${target}.test`,
    serverIdentityId: homeId, accountId, currentAccount: true,
  });
  expect(await resolveServerCredentialAccountScope(serverId)).toMatchObject({ kind: 'bound' });
  const observation = { status: 'drifted', backend: 'apt', pendingAll: 1, pendingSecurity: 1 };
  const plan = MachineSetupEffectPlanV1Schema.parse({
    v: 1, basis: { kind: 'updates', machineId, scope: 'security' },
    steps: [{ id: 'update', kind: 'package', manager: 'apt', packages: [{ name: 'openssl', version: '1.2' }] }],
    nativeFacts: [{ stepId: 'update', status: 'drifted', facts: {} }], planDigest: 'b'.repeat(64),
  });
  const runId = 'fleet-update-run';
  const admittedRollout = vi.fn(async () => ({ operationId, runId }));
  homes.answer(serverId, '/v1/actions/machines.setup.plan', { select: async body => {
    const envelope = ExternalActionRequestEnvelopeV1Schema.parse(body);
    return { body: { v: 1, actionId: 'machines.setup.plan', requestId: envelope.requestId, execution: {
      ok: true,
      result: { desiredRevision: 0, sources: [{ kind: 'direct', setup: {} }], exclusions: [], support: [],
        updates: { observation, plan }, review: { target: { homeId, machineId }, administratorRequired: true, downtime: 'possible' } },
    } } };
  } });
  const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
    actionAutomations: createActionAutomationHttpPortV1({
      accountId,
      async request(path, { method }) {
        expect([method, path]).toEqual(['GET', AUTOMATION_ACTION_INDEX_HTTP_PATH_V1]);
        return { v: 1, rows: [] };
      },
    }),
    machineSetupUpdatesRollout: admittedRollout,
  }));
  const boundary = await answerExternalActionAccountForHome(homes, serverId, {
    machineId, actionId, tokenEpoch: 0, requesterInvocation: 'optional',
    failure: result => {
      const failure = ActionExecuteFailureSchema.safeParse(result);
      return failure.success ? failure.data : null;
    },
    execute: async (input, transport) => {
      const authorization = transport.authorization;
      if (!authorization) throw new Error('Rollout must use the signed Home admission');
      const result = await receiver.execute(actionId, input, {
        surface: transport.invocation?.surface ?? 'ui', authority: transport.invocation?.authority ?? 'present_user',
        actionCaller: transport.invocation?.caller ?? { kind: 'host' },
        serverId, serverIdentityId: homeId, runtimeAccountId: accountId, actionRequestId: transport.requestId,
        externalActionTarget: transport.target,
        // Model a receiving Machine that requires its own review before admitting the update.
        presentUserConfirmation: choice !== 'run after an additional review' || transport.invocation?.presentUserConfirmation?.reviewDigest
          ? transport.invocation?.presentUserConfirmation : undefined,
        externalActionExecutionAuthorization: authorization, originalActionEnvelope: transport.envelope,
        signExternalActionApprovalInput: ({ actionId, input: reviewedInput, target, requesterConfirmation, sessionTargetsV1 }) =>
          boundary.signApprovalInput({ authorizationToken: authorization.token, actionId, input: reviewedInput, target,
            ...(requesterConfirmation ? { requesterConfirmation } : {}), ...(sessionTargetsV1 ? { sessionTargetsV1 } : {}) }),
      });
      return result.ok ? result.result : result;
    },
  });
  const pendingSave = createDeferred<void>();
  const artifacts = homes.artifacts(serverId);
  const waitForSave = vi.fn(() => pendingSave.promise);
  if (choice === 'save for later') {
    artifacts.afterNextCreate(waitForSave);
  } else if (choice === 'conflicting save') {
    homes.answer(serverId, 'POST /v1/artifacts', { select: async () => {
      await waitForSave();
      return { status: 409, body: { error: 'conflict' } };
    } });
  }
  storage.getState().applyMachines([machine(machineId, true, observation)], true, { sourceServerId: serverId });
  const screen = await renderScreen(<MachineFleetUpdatesView />);
  let rolloutPresses = 0;
  const press = async (testID: string) => {
    const button = screen.root.findAll(node => node.props.testID === testID && typeof node.props.onPress === 'function')[0]!;
    await act(async () => button.props.onPress());
    if (testID === 'machines.updates.start') rolloutPresses += 1;
  };
  const progress = () => findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machines.updates.progress' })?.props;
  const failed = () => findTestInstanceByTypeWithProps(screen, SurfaceStateCard, { testID: 'machines.updates.failed' })?.props;
  try {
    await press('machines.updates.review');
    await press('machines.updates.prepare');
    await vi.waitFor(() => expect(screen.findByTestId('machines.updates.start'), String(failed()?.diagnosticCode)).toBeTruthy());
    if (saving) {
      const when = screen.root.findAll(node => node.props.testID === 'machines.updates.when' && typeof node.props.onChange === 'function')[0]!;
      await act(async () => when.props.onChange('later'));
      await press('machines.updates.start');
      await vi.waitFor(() => expect(waitForSave).toHaveBeenCalledTimes(1));
      try {
        expect(screen.findHostByTestId('machines.updates.cancel')?.props.accessibilityState?.disabled).toBe(true);
      } finally {
        await act(async () => pendingSave.resolve());
      }
      if (choice === 'save for later') {
        await vi.waitFor(() => expect(router.spies.push).toHaveBeenCalledTimes(1));
        expect(artifacts.list()).toHaveLength(1);
        const id = artifacts.list()[0]?.id;
        expect(router.spies.push).toHaveBeenCalledWith({ pathname: '/workflows/[id]', params: { id, intent: 'schedule', serverId: homeId } });
        return;
      }
      await vi.waitFor(() => expect(failed()).toMatchObject({
        kind: 'error',
        diagnosticCode: 'currentness_conflict',
        title: t('workflows.problem.conflict'),
      }));
      return;
    }
    if (choice === 'run now') {
      const how = screen.root.findAll(node => node.props.testID === 'machines.updates.how' && typeof node.props.onChange === 'function')[0]!;
      await act(async () => how.props.onChange('collect_outcomes'));
    }
    await press('machines.updates.start');
    if (choice === 'run after an additional review') {
      await vi.waitFor(() => expect(screen.findByTestId('machines.updates.confirmation')).toBeTruthy());
      expect(admittedRollout).not.toHaveBeenCalled();
      await press('machines.updates.start');
    }
    await vi.waitFor(() => expect(admittedRollout).toHaveBeenCalledTimes(1));
    expect(rolloutPresses).toBe(choice === 'run now' ? 1 : 2);
    expect(admittedRollout).toHaveBeenCalledWith(expect.objectContaining({
      input: expect.objectContaining({ failurePolicy: choice === 'run now' ? 'collect_outcomes' : 'fail_stop' }),
    }));
    await vi.waitFor(() => expect(progress()).toMatchObject({ kind: 'loading' }));
    await act(async () => publishActionOperationObservation({ serverId: getActiveServerSnapshot().serverId, machineId, observation: 'available', snapshots: [
      ActionOperationSnapshotV1Schema.parse({ version: 1, operationId, revision: 2, actionId,
        scope: { accountId, machineId }, title: 'Roll out updates',
        ...(choice === 'run now'
          ? { state: 'succeeded', result: { operationId, runId } }
          : { state: 'failed', error: { errorCode: 'machine_offline', error: 'machine_offline' } }),
        createdAt: 1, startedAt: 2, settledAt: 3, cancellation: 'supported' }),
    ] }));
    if (choice === 'run now') {
      await vi.waitFor(() => expect(progress()).toMatchObject({
        kind: 'success',
        title: t('workflows.runState.succeeded'),
        action: { label: t('machineFleetUpdates.showDetails'), onPress: expect.any(Function) },
      }));
      await act(async () => progress()?.action.onPress());
      expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({ props: { serverId: homeId, operationId } }));
      return;
    }
    await vi.waitFor(() => expect(progress()?.kind).toBe('error'));
    expect(progress()).toMatchObject({
      diagnosticCode: 'machine_offline',
      title: t('errors.machineNotAnswering'),
    });
  } finally {
    await screen.unmount();
  }
});

const machine = (id: string, online: boolean, updates: object) =>
  createMachineFixture({
    id,
    metadata: { ...createMachineFixture().metadata!, displayName: id },
    active: online,
    activeAt: online ? Date.now() : 1,
    daemonState: {
      status: 'running',
      setup: {
        version: 1,
        desiredRevision: 0,
        status: 'drifted',
        recipes: [],
        updates,
      },
    },
  });

function textOf(node: ReactTestInstance | null | undefined): string {
  if (!node) return '';
  return node.children
    .map((child) => (typeof child === 'string' ? child : textOf(child)))
    .join(' ');
}

it('heads the table with the fleet in one count line and offers the rollout only where updates of that kind wait', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  storage.getState().applyMachines(
    [
      machine('hetzner', true, {
        status: 'drifted',
        backend: 'apt',
        pendingSecurity: 3,
        pendingAll: 7,
        rebootNeeded: false,
      }),
      machine('vps', true, {
        status: 'drifted',
        backend: 'apt',
        pendingSecurity: 0,
        pendingAll: 2,
        rebootNeeded: true,
      }),
      machine('build', false, {
        status: 'drifted',
        backend: 'apt',
        pendingSecurity: 4,
        pendingAll: 9,
      }),
    ],
    true,
    { sourceServerId: serverId },
  );
  const screen = await renderScreen(<MachineFleetUpdatesView />);
  const byTestID = (testID: string) =>
    screen.root.findAll(
      (node) =>
        node.props.testID === testID && typeof node.props.title === 'string',
    )[0];
  const pressable = (testID: string) =>
    screen.root.findAll(
      (node) =>
        node.props.testID === testID &&
        typeof node.props.onPress === 'function',
    )[0]!;

  // The status line holds counts. Each machine keeps its name in the table.
  expect(
    textOf(screen.findByTestId('machines.updates.header:count')),
  ).toContain(t('machineFleetUpdates.statusPartial', { count: 2, checked: 2, total: 3 }));
  expect(textOf(screen.findByTestId('machines.updates.header:count')))
    .toContain(t('machineFleetUpdates.offlineCount', { count: 1 }));
  expect(textOf(screen.findByTestId('machines.updates.header:count'))).not.toContain('build');
  expect(screen.getTextContent()).toContain('build');

  await act(async () => {
    pressable('machines.updates.review').props.onPress();
  });
  // Security only reaches hetzner; build is offline and is named as skipped, not counted.
  expect(byTestID('machines.updates.prepare')?.props.title).toBe(
    t('machineFleetUpdates.prepare', { count: 1 }),
  );
  expect(byTestID('machines.updates.scope')?.props.subtitle).toContain(
    t('machineFleetUpdates.skippedOffline', { names: 'build' }).split(': ')[0]!,
  );
  await act(async () => {
    byTestID('machines.updates.scope')!.props.onChange('all');
  });
  expect(byTestID('machines.updates.prepare')?.props.title).toBe(
    t('machineFleetUpdates.prepare', { count: 2 }),
  );
});

it('keeps the rollout reach bounded at fleet scale: names up to two machines, then counts them', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  const security = { status: 'drifted', backend: 'apt', pendingSecurity: 1, pendingAll: 1 };
  storage.getState().applyMachines(
    [
      ...Array.from({ length: 40 }, (_, index) => machine(`online-${index}`, true, security)),
      ...Array.from({ length: 500 }, (_, index) => machine(`asleep-${index}`, false, security)),
    ],
    true,
    { sourceServerId: serverId },
  );
  const screen = await renderScreen(<MachineFleetUpdatesView />);
  const scope = () => screen.root.findAll(
    (node) => node.props.testID === 'machines.updates.scope' && typeof node.props.subtitle === 'string',
  )[0];
  await act(async () => {
    screen.root.findAll(
      (node) => node.props.testID === 'machines.updates.review' && typeof node.props.onPress === 'function',
    )[0]!.props.onPress();
  });
  // One rule with the page's count line: a fleet's machines are counted, never listed one by one.
  expect(scope()?.props.subtitle).toBe([
    t('allMachines.machinesCount', { count: 40 }),
    t('machineFleetUpdates.offlineCount', { count: 500 }),
  ].join(' · '));
  expect(textOf(screen.findByTestId('machines.updates.header:count')))
    .toContain(t('machineFleetUpdates.offlineCount', { count: 500 }));
});

it('says how to get a check when no Machine has checked its updates yet, and only while one can answer', async () => {
  const serverId = getActiveServerSnapshot().serverId;
  // Published update facts without counts: the Machine has not checked yet (it checks only when asked).
  const unchecked = { status: 'drifted', backend: 'apt' };
  storage.getState().applyMachines(
    [machine('hetzner', true, unchecked), machine('build', false, unchecked)],
    true,
    { sourceServerId: serverId },
  );
  const screen = await renderScreen(<MachineFleetUpdatesView />);
  const countLine = () => textOf(screen.findByTestId('machines.updates.header:count'));
  expect(countLine()).toContain(t('machineFleetUpdates.notChecked'));
  // "Not checked yet" never stands alone with nothing to press: it names the way to a check (R6 Updates).
  expect(countLine()).not.toContain(t('machineFleetUpdates.notCheckedHint'));
  expect(screen.getTextContent()).toContain(t('machineFleetUpdates.notCheckedHint'));
  await screen.unmount();

  // Every Machine offline: opening one cannot check it, so the line offers no such way.
  storage.getState().applyMachines([machine('build', false, unchecked)], true, { sourceServerId: serverId });
  const offline = await renderScreen(<MachineFleetUpdatesView />);
  expect(textOf(offline.findByTestId('machines.updates.header:count'))).toContain(t('machineFleetUpdates.notChecked'));
  expect(offline.getTextContent()).not.toContain(t('machineFleetUpdates.notCheckedHint'));
  await offline.unmount();
});
