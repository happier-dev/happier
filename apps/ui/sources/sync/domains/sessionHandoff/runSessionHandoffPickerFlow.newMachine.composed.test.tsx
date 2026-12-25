import * as React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { CustomModalChromeConfig } from '@/modal';
import type { SessionHandoffProgressModal } from '@/components/sessions/handoff/SessionHandoffProgressModal';
import { installSessionHandoffCommonModuleMocks } from '@/components/sessions/handoff/sessionHandoffTestHelpers';

type ShownModal = Readonly<{
  component: React.ComponentType<Record<string, unknown>>;
  props: Record<string, unknown>;
  onRequestClose?: () => void;
}>;
type ProgressProps = React.ComponentProps<typeof SessionHandoffProgressModal>;

// The modal host is the presentation boundary: it records what the flow shows and how it updates it.
const modal = vi.hoisted(() => ({
  shown: [] as Array<{ id: string; config: ShownModal }>,
  updates: [] as Array<{ id: string; props: Record<string, unknown> }>,
  hidden: [] as string[],
}));
installSessionHandoffCommonModuleMocks({
  storage: (importOriginal) => importOriginal(),
  modal: async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
      spies: {
        show: (config: unknown) => {
          const id = `modal-${modal.shown.length + 1}`;
          modal.shown.push({ id, config: config as ShownModal });
          return id;
        },
        update: (id: string, props: unknown) => {
          modal.updates.push({ id, props: props as Record<string, unknown> });
        },
        hide: (id: string) => { modal.hidden.push(id); },
      },
    }).module;
  },
});

const { installSessionOpsNetworkBoundary } =
  await import('@/dev/testkit/harness/sessionOpsNetworkBoundary');
const network = await installSessionOpsNetworkBoundary();
const { loadSyncSingletonForTests } =
  await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { createActionExecutorBoundaryFixture, createUiActionExecutorBoundary } =
  await import('@/dev/testkit/fixtures/actionExecutorBoundary');
const frontDoor =
  await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const { createManagedMachineSelectionDraft } =
  await import('@/sync/domains/state/newSessionManagedMachineDraft');
const managedCreation = await import('@/components/settings/machines/managed/managedMachineCreation');
const { SessionHandoffPickerModal } =
  await import('@/components/sessions/handoff/SessionHandoffPickerModal');
const { SessionHandoffProgressModal: ProgressModal } =
  await import('@/components/sessions/handoff/SessionHandoffProgressModal');
const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { runSessionHandoffPickerFlow } =
  await import('./runSessionHandoffPickerFlow');

afterEach(() => {
  standardCleanup();
  modal.shown.length = 0;
  modal.updates.length = 0;
  modal.hidden.length = 0;
  vi.restoreAllMocks();
});
afterAll(() => network.dispose());

describe('handoff whose start fails after the Session moved', () => {
  it.each([
    ['to another computer', { machineId: 'office', path: '/work' }],
    ['to another folder of the same computer', { machineId: 'laptop', path: '/work/app' }],
  ])('tells the dialog where the Session was, so it can say it moved %s', async (_name, target) => {
    const { storage } = await import('@/sync/domains/state/storage');
    const { createSessionFixture } = await import('@/dev/testkit');
    storage.getState().activateProfileScope({ serverId: 'server', accountId: 'account' });
    const livesIn = (place: Readonly<{ machineId: string; path: string }>) => storage.getState().applySessions([createSessionFixture({
      id: 'sess_1', serverId: 'server', metadata: { ...createSessionFixture().metadata!, ...place },
    })]);
    livesIn({ machineId: 'laptop', path: '/work' });
    const flow = runSessionHandoffPickerFlow({
      // The Machines carry the move: its start wrote the new place before it failed.
      execute: async () => {
        livesIn(target);
        return { ok: false, errorCode: 'SPAWN_FAILED', error: 'SPAWN_FAILED' };
      },
      sessionId: 'sess_1', sourceMachineId: 'laptop', serverId: 'server', placement: 'session_info',
    });
    await vi.waitFor(() => expect(modal.shown[0]?.config.component).toBe(SessionHandoffPickerModal));
    (modal.shown[0]!.config.props as { onResolve: (value: unknown) => void }).onResolve({
      targetMachineId: target.machineId, targetPath: target.path, targetMachineLabel: 'Office Linux',
      sessionLabel: 'Fix checkout total clipping', sourceMachineLabel: 'leeroy-mbp', workspaceAction: { kind: 'none' },
    });
    expect(await flow).toMatchObject({ ok: false, errorCode: 'SPAWN_FAILED' });
    const shown = modal.shown.find(entry => entry.config.component === ProgressModal);
    if (!shown) throw new Error('The handoff never showed its progress dialog');
    const props = Object.assign({}, shown.config.props,
      ...modal.updates.filter(update => update.id === shown.id).map(update => update.props)) as ProgressProps;
    const setChrome = vi.fn();
    await renderScreen(<ProgressModal {...props} onClose={() => {}} setChrome={setChrome} />);
    expect(setChrome.mock.calls.at(-1)?.[0].title).toBe('sessionHandoff.failure.movedNotStartedTitle');
    // The choice behind the dialog is done with: another try would move the Session a second time.
    expect(modal.hidden).not.toContain(modal.shown[0]!.id);
    shown.config.onRequestClose?.();
    expect(modal.hidden).toContain(modal.shown[0]!.id);
  });
});

describe('handoff to a new machine that could not be created', () => {
  it.each([false, true])('shows why the new destination failed and retries a bound Machine (bound=%s)', async (bound) => {
    const controller = {
      machineId: 'controller',
      installationId: 'installation',
    };
    const launch = {
      provider: { pluginId: 'custom.compute', localId: 'native' },
      schemaVersion: 1,
      name: 'Boat · Node 22',
      choices: {},
    };
    const draft = createManagedMachineSelectionDraft({
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
      selection: {
        kind: 'one-off',
        homeId: 'home',
        launch,
        controller,
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
      },
      receipt: {
        launch,
        controller,
        optionStatus: 'current',
        prerequisites: [],
        billing: { location: 'local', stoppedBilling: 'not-billed' },
        retentionCapabilities: {
          supportedIntents: ['start', 'stop', 'delete'],
        },
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
      },
    });
    const machine: ManagedMachineFullV1 = {
      id: 'managed',
      homeId: 'home',
      custodianAccountId: 'account',
      controller,
      launch,
      allocation: bound ? 'bound' : 'confirmed-absent',
      ...(bound ? { resource: { contributionRef: launch.provider, schemaVersion: 1, value: { nativeId: 'guest' } } } : {}),
      creationState: 'active',
      desired: 'start',
      desiredWhen: 'now',
      intentRevision: 1,
      retention: { kind: 'until-delete' },
      wakeOnAcceptedMessage: false,
    };
    // The first creation settles with the controller's typed refusal.
    const operation: ActionOperationSnapshotV1 = {
      version: 1,
      operationId: 'creation',
      revision: 2,
      actionId: 'machines.managed.acquire',
      state: 'failed',
      scope: { accountId: 'account', machineId: controller.machineId },
      title: 'Create guest',
      createdAt: 1,
      startedAt: 1,
      settledAt: 2,
      cancellation: 'supported',
      domainRef: { kind: 'managedMachine', id: machine.id, controller },
      error: {
        errorCode: 'controller_unavailable',
        error: 'controller_unavailable',
        failureCause: {
          phase: 'machines.managed.acquire',
          errorClass: 'Error',
          errorCode: 'controller_unavailable',
          httpStatus: null,
        },
      },
    };
    const settings = ActionsSettingsV1Schema.parse({
      v: 1,
      approvalWaivedSurfaces: {
        'machines.managed.acquire': ['ui'],
        'machines.managed.get': ['ui'],
        'machines.managed.bootstrap.retry': ['ui'],
        'action.operations.get': ['ui'],
        'session.handoff': ['ui'],
      },
    });
    const handoffStarts = vi.fn();
    const retryInstallation = vi.fn();
    const acquire = vi.fn();
    const readOperation = vi.fn();
    let recovered = false;
    const { error: _error, ...initialOperation } = operation;
    const recoveredOperation = {
      ...initialOperation,
      actionId: 'machines.managed.bootstrap.retry',
      operationId: 'installation-retry',
      state: 'succeeded',
    } satisfies ActionOperationSnapshotV1;
    const executor = createUiActionExecutorBoundary(
      createActionExecutorBoundaryFixture({
        readActionsSettings: () => settings,
        managedMachineAction: async (request) => {
          if (request.actionId === 'machines.managed.get') {
            return recovered
              ? { ...machine, intentRevision: 2, enrolledMachineId: 'enrolled' }
              : machine;
          }
          if (request.actionId === 'machines.managed.bootstrap.retry') {
            retryInstallation(request.input);
            recovered = true;
            return { managedId: machine.id, operation: { operationId: recoveredOperation.operationId } };
          }
          acquire(request.input);
          return { managedId: machine.id, operation: { operationId: operation.operationId } };
        },
        actionOperationAction: async () => {
          readOperation();
          return { kind: 'found', operation: recovered ? recoveredOperation : operation };
        },
        sessionHandoffStart: async (request) => {
          handoffStarts(request);
          throw new Error('End the fixture at the handoff transport boundary');
        },
      }),
      'account',
      settings,
    );
    vi.spyOn(frontDoor, 'createFrontDoorActionExecute').mockReturnValue(
      frontDoor.createFrontDoorActionExecute(executor),
    );

    const flow = runSessionHandoffPickerFlow({
      execute: executor.execute,
      sessionId: 'sess_1',
      sourceMachineId: 'source',
      serverId: 'server',
      placement: 'session_info',
    });
    // The person picks the preset on the real sheet; its submit hands the flow the sheet's choice and names.
    await vi.waitFor(() =>
      expect(modal.shown[0]?.config.component).toBe(
        SessionHandoffPickerModal,
      ),
    );
    const sheet = modal.shown[0]!.config.props as {
      onResolve: (value: unknown) => void;
    };
    sheet.onResolve({
      managedTarget: {
        draft,
        lifetime: {
          scope: { serverId: 'server', accountId: 'account' },
          isCurrent: () => true,
          onRetire: () => ({ dispose: () => {} }),
        },
        onApprovalPending: () => {
          throw new Error('Unexpected approval');
        },
      },
      targetMachineLabel: 'Boat · Node 22',
      sessionLabel: 'Fix checkout total clipping',
      sourceMachineLabel: 'leeroy-mbp',
      workspaceAction: { kind: 'none' },
    });
    const result = await flow;
    expect(result).toMatchObject({
      ok: false,
      errorCode: 'controller_unavailable',
    });
    expect(handoffStarts).not.toHaveBeenCalled();

    const shown = modal.shown.find(
      (entry) => entry.config.component === ProgressModal,
    );
    if (!shown) throw new Error('The handoff never showed its progress dialog');
    const props = Object.assign(
      {},
      shown.config.props,
      ...modal.updates
        .filter((update) => update.id === shown.id)
        .map((update) => update.props),
    ) as ProgressProps;
    let chrome: CustomModalChromeConfig | null = null;
    const closeDialog = vi.fn();
    // As the dialog frame does: the body publishes its chrome, and the frame draws the footer under it.
    function DialogFrame() {
      const [published, setPublished] = React.useState<CustomModalChromeConfig | null>(null);
      const publish = React.useCallback((next: CustomModalChromeConfig | null) => {
        chrome = next;
        setPublished(next);
      }, []);
      return (
        <>
          <ProgressModal {...props} onClose={closeDialog} setChrome={publish} />
          {published && 'footer' in published ? published.footer : null}
        </>
      );
    }
    const screen = await renderScreen(<DialogFrame />);
    const card = chrome as Extract<
      CustomModalChromeConfig,
      { kind: 'card' }
    > | null;

    // What failed leads: the machine that couldn't be created, not a generic handoff failure.
    expect(card?.title).toBe('sessionHandoff.failure.couldntCreate');
    // Which session was moving, from where, to which new machine.
    expect(card?.subtitle).toBe('sessionHandoff.routeToNewMachine');
    // Why, under the failed step, in the words the machine list uses for the same refusal.
    expect(
      screen.findByTestId('session-handoff-progress-step:create-machine:detail')
        ?.props.children,
    ).toBe('managedMachines.controller.requiredUnnamed');
    expect(screen.getTextContent()).toContain(
      'sessionHandoff.failure.nothingMoved',
    );
    expect(
      screen.findByTestId('session-handoff-progress-retry'),
    ).not.toBeNull();
    await screen.pressByTestIdAsync('session-handoff-progress-details-toggle');
    expect(screen.getTextContent()).toContain('machines.managed.acquire');
    if (bound) {
      await screen.pressByTestIdAsync('session-handoff-progress-retry');
      try {
        // Both versions observe an operation after Retry. At that boundary the
        // bootstrap request must already have been made for the admitted Machine.
        await vi.waitFor(() => expect(readOperation).toHaveBeenCalledTimes(2));
        expect(retryInstallation).toHaveBeenCalledExactlyOnceWith({
          homeId: 'home', managedId: 'managed', expectedIntentRevision: 1,
        });
        await vi.waitFor(() => expect(handoffStarts).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ targetMachineId: 'enrolled' }),
        ));
        expect(acquire).toHaveBeenCalledTimes(1);
      } finally {
        await screen.unmount();
      }
      return;
    }
    await screen.unmount();
  });

  it('selects setup recovery over installation and creation from the managed creation producer', async () => {
    const controller = {
      machineId: 'controller',
      installationId: 'installation',
    };
    const launch = {
      provider: { pluginId: 'custom.compute', localId: 'native' },
      schemaVersion: 1,
      name: 'Boat · Node 22',
      choices: {},
    };
    const draft = createManagedMachineSelectionDraft({
      enrollmentIdentity: { kind: 'guestProcess', role: 'sandbox' },
      selection: {
        kind: 'one-off',
        homeId: 'home',
        launch,
        controller,
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
      },
      receipt: {
        launch,
        controller,
        optionStatus: 'current',
        prerequisites: [],
        billing: { location: 'local', stoppedBilling: 'not-billed' },
        retentionCapabilities: {
          supportedIntents: ['start', 'stop', 'delete'],
        },
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
      },
    });
    const machine: ManagedMachineFullV1 = {
      id: 'managed-setup',
      homeId: 'home',
      custodianAccountId: 'account',
      controller,
      launch,
      allocation: 'bound',
      resource: { contributionRef: launch.provider, schemaVersion: 1, value: { nativeId: 'guest' } },
      creationState: 'active',
      desired: 'start',
      desiredWhen: 'now',
      intentRevision: 1,
      retention: { kind: 'until-delete' },
      wakeOnAcceptedMessage: false,
      enrolledMachineId: 'enrolled',
      preset: { id: 'preset-1', revision: 1, contentEncryptionMode: 'plain' },
      machineSetup: {
        setup: { scripts: [{ body: 'echo setup' }] },
        state: 'failed',
        errorCode: 'setup_failed',
      },
    };
    const operation: ActionOperationSnapshotV1 = {
      version: 1,
      operationId: 'creation-ok',
      revision: 2,
      actionId: 'machines.managed.acquire',
      state: 'succeeded',
      scope: { accountId: 'account', machineId: controller.machineId },
      title: 'Create guest',
      createdAt: 1,
      startedAt: 1,
      settledAt: 2,
      cancellation: 'supported',
      domainRef: { kind: 'managedMachine', id: machine.id, controller },
    };
    const settings = ActionsSettingsV1Schema.parse({
      v: 1,
      approvalWaivedSurfaces: {
        'machines.managed.acquire': ['ui'],
        'machines.managed.get': ['ui'],
        'machines.managed.bootstrap.retry': ['ui'],
        'action.operations.get': ['ui'],
      },
    });
    const retryInstallation = vi.fn();
    const executor = createUiActionExecutorBoundary(
      createActionExecutorBoundaryFixture({
        readActionsSettings: () => settings,
        managedMachineAction: async (request) => {
          if (request.actionId === 'machines.managed.get') return machine;
          if (request.actionId === 'machines.managed.bootstrap.retry') {
            retryInstallation(request.input);
            return { managedId: machine.id, operation: { operationId: 'unexpected' } };
          }
          return { managedId: machine.id, operation: { operationId: operation.operationId } };
        },
        actionOperationAction: async () => ({ kind: 'found', operation }),
      }),
      'account',
      settings,
    );
    vi.spyOn(frontDoor, 'createFrontDoorActionExecute').mockReturnValue(
      frontDoor.createFrontDoorActionExecute(executor),
    );
    const observed: Array<Parameters<typeof managedCreation.selectManagedMachineCreationRetryAction>[0]> = [];
    const acquired = await managedCreation.runManagedMachineCreation({
      draft,
      acquisition: { requestId: 'req-setup', selection: draft.selection },
      scope: { serverId: 'server', accountId: 'account' },
      signal: new AbortController().signal,
      isCurrent: () => true,
      onAcquisitionChange: () => {},
      onProgress: (progress) => { observed.push(progress); },
      onApprovalPending: () => { throw new Error('Unexpected approval'); },
    });
    expect(acquired).toMatchObject({ kind: 'failed', code: 'setup_failed' });
    const terminal = observed.at(-1);
    expect(terminal).toMatchObject({ kind: 'failed', retrySetupAvailable: true });
    expect(managedCreation.selectManagedMachineCreationRetryAction(terminal)).toBe('setup');
    expect(managedCreation.selectManagedMachineCreationRetryAction({ kind: 'failed', code: 'x', retryInstallationAvailable: true })).toBe('installation');
    expect(managedCreation.selectManagedMachineCreationRetryAction({ kind: 'failed', code: 'x' })).toBe('creation');
    expect(retryInstallation).not.toHaveBeenCalled();
  });
});
