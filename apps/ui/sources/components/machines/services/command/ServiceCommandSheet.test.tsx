import { installationRecipientAnswerFixture, installationXWingFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import sodium from 'libsodium-wrappers';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { WorkflowMachineCommandOutputV1 } from '@happier-dev/protocol/workflows/commandOutputV1';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
  type ExternalActionRequestEnvelopeV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ACTION_OPERATION_RPC_METHODS_V1, ACTION_OPERATION_RPC_METHODS_V2, ActionOperationSnapshotV1Schema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import type { LibsodiumKeyPair } from '@/encryption/libsodium.lib';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import {
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { t } from '@/text';
import { act, createDeferred } from '@/dev/testkit';

// The log viewport's recycler depends on native layout; render its rows deterministically at that boundary.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

// Only the authenticated Home HTTP boundary is substituted. The sheet, its hook, the Action front door, the executor's
// Machine-owned admission routing and the requester sealing stay real; the daemon's reply is the boundary answer.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const operationRpc = vi.hoisted(() => ({
  request: vi.fn<(request: { method: string; payload?: unknown }) => Promise<unknown>>(),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return createServerScopedMachineRpcBoundaryMock(operationRpc.request);
});
const { ServiceCommandSheet } = await import('./ServiceCommandSheet');

const actionId = 'machines.services.exec';
const actionPath = `/v1/actions/${actionId}`;
const target = {
  kind: 'current' as const,
  serviceId: 'web',
  expectedGeneration: 'gen-7',
};
let serverId: string;
let installationKey: LibsodiumKeyPair;

type Received = Readonly<{
  envelope: ExternalActionRequestEnvelopeV1;
  confirmedActionId: string | null;
}>;

beforeEach(async () => {
  operationRpc.request.mockReset();
  operationRpc.request.mockImplementation(async request =>
    request.method === ACTION_OPERATION_RPC_METHODS_V2.list ? { items: [], nextCursor: null } : { kind: 'not_found' });
  await sodium.ready;
  installationKey = sodium.crypto_sign_seed_keypair(
    new Uint8Array(32).fill(23),
  );
  await homes.reset();
  await initializeRealAppRuntimeForTests();
  installHomeGovernanceBoundaries(homes);
  serverId = await homes.addHome({
    name: 'Service command',
    serverUrl: 'https://service-command.test',
    serverIdentityId: 'srv_service_command',
    accountId: 'account',
    currentAccount: true,
    active: true,
  });
  const { TokenStorage } = await import('@/auth/storage/tokenStorage');
  const { restoreConnectionToActiveServer } =
    await import('@/sync/runtime/orchestration/connectionManager');
  const credentials = await TokenStorage.getCredentialsForServerUrl(
    'https://service-command.test',
    { serverId },
  );
  if (!credentials)
    throw new Error('Service command Home credentials unavailable');
  await restoreConnectionToActiveServer(credentials);
});
afterEach(async () => {
  await homes.reset();
  standardCleanup();
});

/** The Machine daemon's side of the boundary: it receives each exec and answers with `reply`. */
function answerExec(
  reply: (envelope: ExternalActionRequestEnvelopeV1) => unknown,
): Received[] {
  const received: Received[] = [];
  const row = {
    ...createPlainMachineRowFixture({ id: 'machine', accountId: 'account' }),
    installationId: 'installation',
    installationPublicKey: encodeBase64(installationKey.publicKey, 'base64'),
  };
  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (body) => ({
      body: await createMachineReadBatchResponseFixture(body, () => row).json(),
    }),
  });
  const authorize = (
    envelope: ExternalActionRequestEnvelopeV1,
    authentication: unknown,
  ) => ({
    v: 1,
    token: 'service-command-proof',
    installationRecipient: installationRecipientAnswerFixture({ publicKey: installationKey.privateKey.slice(32), secretKey: installationKey.privateKey }, 'installation'), binding: {
      serverIdentityId: 'srv_service_command',
      accountId: 'account',
      authentication,
      actionId,
      requestId: envelope.requestId,
      target: { kind: 'machine', machineId: 'machine' },
      machineId: 'machine',
      installationId: 'installation',
      custodianAccountId: 'account',
      accountEncryptionMode: 'plain',
      requestEnvelopeDigest:
        computeExternalActionRequestEnvelopeDigestV1(envelope),
    },
  });
  homes.answer(serverId, `${actionPath}/execution-authorization`, {
    select: (body) => {
      const request = body as { envelope: unknown; authentication?: unknown };
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(
        request.envelope,
      );
      return { body: authorize(envelope, { kind: 'account', tokenEpoch: 0 }) };
    },
  });
  homes.answer(serverId, actionPath, {
    select: async (body) => {
      const request =
        ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
      const requester = request.executionAuthorization
        ? openExternalActionRequesterAccountContextV1({
            authorization: request.executionAuthorization,
            purpose: { kind: 'external_action' },
            machineId: 'machine',
            installationId: 'installation',
            serverIdentityId: 'srv_service_command',
            installationXWing: installationXWingFixture(installationKey.privateKey),
            includeInvocation: true,
          })
        : null;
      // A plain Account sends the readable V1 envelope.
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
      received.push({
        envelope,
        confirmedActionId:
          requester?.invocation?.presentUserConfirmation?.actionId ?? null,
      });
      return {
        body: {
          v: 1,
          actionId,
          requestId: envelope.requestId,
          execution: { ok: true, result: await reply(envelope) },
        },
      };
    },
  });
  return received;
}

const render = () =>
  renderScreen(
    <ServiceCommandSheet
      serverId={serverId}
      machineId="machine"
      machineName="shop-prod"
      serviceName="web"
      place="shop · Production"
      target={target}
    />,
  );

it('returns to the command output when a Machine asks for approval', async () => {
  const { createUiApprovalRequest, decideApprovalAsInbox, installOwnMachineApprovalReplayBoundary } =
    await import('@/dev/testkit/harness/approvalInbox');
  const { Modal } = await import('@/modal');
  const show = vi.spyOn(Modal, 'show').mockReturnValue('command-approval');
  const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
  const onClose = vi.fn();
  const output = { exitCode: 7, stdout: 'approved command output', stderr: '' };
  const executed = vi.fn(async () => output);
  await installOwnMachineApprovalReplayBoundary({ harness: homes, serverId, accountId: 'account', machineId: 'machine',
    machineServiceEffects: {
      machineServiceScope: async ({ input }) => ({ kind: 'machine', machineId: input.machineId }),
      machineServiceExec: executed,
    },
  });
  let artifactId: string | null = null;
  const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
  const real = createFrontDoorActionExecute();
  const execute = Object.assign(real, { confirmed: async (...args: Parameters<typeof real.confirmed>) => {
    const [, actionInput, options] = args;
    artifactId = await createUiApprovalRequest({ serverId, actionId, actionRequestId: options?.actionRequestId ?? 'command-approval',
      actionInput, externalActionTarget: { kind: 'machine', machineId: 'machine' } });
    return { ok: true as const, result: { kind: 'approval_request_created', artifactId, actionId } };
  } });
  const screen = await renderScreen(<ServiceCommandSheet
    serverId={serverId} machineId="machine" machineName="shop-prod" serviceName="web"
    place={null} target={target} onClose={onClose} execute={execute} />);
  try {
    screen.changeTextByTestId('service-command.input', 'node --version');
    await vi.waitFor(() => expect(screen.findHostByTestId('service-command.run')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() => expect(screen.findHostByTestId('service-command.approval.open'), screen.getTextContent()).not.toBeNull());
    await screen.pressByTestIdAsync('service-command.approval.open');
    expect(onClose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(show.mock.calls.find(([config]) => config.chrome?.testID === 'approvals.in-place.modal')
      ?.[0].props).toMatchObject({ artifactId, serverId: 'srv_service_command' }));
    if (!artifactId) throw new Error('Expected the Machine approval');
    const approvedArtifact = artifactId;
    await act(async () => {
      const decision = await decideApprovalAsInbox(serverId, approvedArtifact, 'approve');
      expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed' } });
    });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(output.stdout));
    expect(screen.findHostByTestId('service-command.status')?.props.children).toMatch(/\b7\b/u);
    expect(executed).toHaveBeenCalledTimes(1);
  } finally {
    await screen.unmount();
    show.mockRestore();
    hide.mockRestore();
  }
});

it("hands the typed words and the person's press to the Machine once, then shows the redacted output and exit code", async () => {
  let output: WorkflowMachineCommandOutputV1 = {
    exitCode: 0,
    stdout: 'Prisma schema loaded\nDatabase schema is up to date!\n',
    stderr: '',
  };
  const received = answerExec(() => output);
  const screen = await render();
  try {
    screen.changeTextByTestId(
      'service-command.input',
      'pnpm prisma migrate status',
    );
    await vi.waitFor(() =>
      expect(
        screen.findHostByTestId('service-command.run')!.props.accessibilityState
          ?.disabled,
      ).toBe(false),
    );
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() =>
      expect(screen.findHostByTestId('service-command.lines')).not.toBeNull(),
    );
    expect(received).toHaveLength(1);
    expect(received[0]!.envelope.input).toMatchObject({
      serverId: 'srv_service_command',
      machineId: 'machine',
      mode: 'exec',
      target,
      argv: ['pnpm', 'prisma', 'migrate', 'status'],
    });
    // The person's press is the approval: the daemon receives it as a present-user confirmation of this Action.
    expect(received[0]!.confirmedActionId).toBe(actionId);
    expect(screen.getTextContent()).toContain('Database schema is up to date!');
    expect(screen.getTextContent()).not.toContain(t('machineServices.command.redactedTruncated'));
    // Run again sends exactly one more exec and replaces the output with the new run's.
    output = { exitCode: 1, stdout: '', stderr: 'Drift detected\n', stderrTruncated: true };
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() =>
      expect(screen.getTextContent()).toContain('Drift detected'),
    );
    expect(screen.getTextContent()).toContain(t('machineServices.command.redactedTruncated'));
    expect(received).toHaveLength(2);
  } finally {
    await screen.unmount();
  }
});

it.each([false, true])('handles Activity settlement ahead of the live reply (incomplete masking: %s)', async incomplete => {
  const admitted = createDeferred<ActionOperationSnapshotV1>();
  const releaseReply = createDeferred<void>();
  operationRpc.request.mockImplementation(async request => {
    if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list && request.payload && typeof request.payload === 'object'
      && 'requestIdentity' in request.payload) {
      return { items: [await admitted.promise], nextCursor: null };
    }
    if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get) {
      return { kind: 'found', operation: await admitted.promise };
    }
    return { items: [], nextCursor: null };
  });
  const received = answerExec(async envelope => {
    admitted.resolve({
      version: 1, operationId: 'service-command-operation', requestId: envelope.requestId,
      revision: 2, actionId, state: 'succeeded', cancellation: 'supported', settledAt: 3,
      scope: { accountId: 'account', machineId: 'machine' }, title: 'Run a command', createdAt: 1, startedAt: 2,
      result: incomplete ? { exitCode: 7, secretMasking: 'incomplete' }
        : { exitCode: 7, stdout: 'retained service output\n', stderr: 'command warning\n' },
    });
    await releaseReply.promise;
    if (incomplete) return { exitCode: 7, stdout: 'private live service output', stderr: '', secretMasking: 'incomplete' };
    throw new TypeError('Service command response lost');
  });
  const screen = await render();
  try {
    screen.changeTextByTestId('service-command.input', 'status');
    await vi.waitFor(() => expect(screen.findHostByTestId('service-command.run')!.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() => expect(received).toHaveLength(1));
    if (incomplete) {
      await vi.waitFor(() => expect(operationRpc.request.mock.calls.some(([request]) => request.method === ACTION_OPERATION_RPC_METHODS_V2.list)).toBe(true));
      expect(screen.getTextContent()).not.toContain('private live service output');
      releaseReply.resolve();
      await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('private live service output');
        expect(screen.getTextContent()).toContain(t('machineServices.logs.maskingIncomplete'));
      });
      return;
    }
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain('retained service output');
      expect(screen.getTextContent()).toContain('command warning');
      expect(screen.findHostByTestId('service-command.run')!.props.accessibilityState?.disabled).toBe(false);
    });
    releaseReply.resolve();
    expect(screen.findHostByTestId('service-command.unknown')).toBeNull();
    expect(received).toHaveLength(1);
  } finally {
    releaseReply.resolve();
    await screen.unmount();
  }
});

it('uses the same primary action to stop the command and shows its retained output', async () => {
  const { installOwnMachineApprovalReplayBoundary } = await import('@/dev/testkit/harness/approvalInbox');
  await installOwnMachineApprovalReplayBoundary({ harness: homes, serverId, accountId: 'account', machineId: 'machine' });
  const admitted = createDeferred<ActionOperationSnapshotV1>();
  const settled = createDeferred<ActionOperationSnapshotV1>();
  const releaseReply = createDeferred<void>();
  const releaseStop = createDeferred<void>();
  operationRpc.request.mockImplementation(async request => {
    if (request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel) {
      expect(request.payload).toEqual({ operationId: 'running-service-command' });
      await releaseStop.promise;
      return { kind: 'requested' };
    }
    if (request.method === ACTION_OPERATION_RPC_METHODS_V2.list && request.payload && typeof request.payload === 'object'
      && 'requestIdentity' in request.payload) {
      return { items: [await admitted.promise], nextCursor: null };
    }
    if (request.method === ACTION_OPERATION_RPC_METHODS_V2.get) {
      const waits = request.payload && typeof request.payload === 'object'
        && 'waitForTerminal' in request.payload && request.payload.waitForTerminal === true;
      return { kind: 'found', operation: await (waits ? settled.promise : admitted.promise) };
    }
    return { items: [], nextCursor: null };
  });
  const received = answerExec(async envelope => {
    admitted.resolve({
      version: 1, operationId: 'running-service-command', requestId: envelope.requestId,
      revision: 1, actionId, state: 'running', cancellation: 'supported',
      scope: { accountId: 'account', machineId: 'machine' }, title: 'Run a command', createdAt: 1, startedAt: 2,
    });
    await releaseReply.promise;
    return { exitCode: 0, stdout: '', stderr: '' };
  });
  const screen = await render();
  try {
    screen.changeTextByTestId('service-command.input', 'sleep 60');
    await vi.waitFor(() => expect(screen.findHostByTestId('service-command.run')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain(t('inbox.actionOperations.cancel.stop'));
      expect(screen.findHostByTestId('service-command.run')?.props.accessibilityState?.disabled).toBe(false);
    });
    expect(screen.getTextContent()).toContain(t('machineServices.command.continuesInActivity'));
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() => {
      expect(operationRpc.request.mock.calls.some(([request]) => request.method === ACTION_OPERATION_RPC_METHODS_V1.cancel)).toBe(true);
      expect(screen.getTextContent()).toContain(t('machineServices.state.stopping'));
      expect(screen.findHostByTestId('service-command.run')?.props.accessibilityState?.disabled).toBe(true);
    });
    const running = await admitted.promise;
    await act(async () => {
      releaseStop.resolve();
      settled.resolve(ActionOperationSnapshotV1Schema.parse({ ...running, state: 'cancelled',
        revision: 2, settledAt: 3, result: { exitCode: 143, stdout: 'partial command output', stderr: '' } }));
    });
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain('partial command output');
      expect(screen.getTextContent()).toContain(t('machineServices.state.stopped'));
    });
    expect(received).toHaveLength(1);
  } finally {
    releaseStop.resolve();
    releaseReply.resolve();
    await screen.unmount();
  }
});

it('refuses shell syntax at the field and says how to run it, without sending anything', async () => {
  const received = answerExec(() => ({ exitCode: 0, stdout: '', stderr: '' }));
  const screen = await render();
  try {
    screen.changeTextByTestId(
      'service-command.input',
      'cat /var/log/app.log | tail',
    );
    await vi.waitFor(() =>
      expect(screen.getTextContent()).toContain(
        t('machineServices.command.shellSyntax'),
      ),
    );
    expect(
      screen.findHostByTestId('service-command.run')!.props.accessibilityState
        ?.disabled,
    ).toBe(true);
    await screen.pressByTestIdAsync('service-command.run');
    expect(received).toHaveLength(0);
  } finally {
    await screen.unmount();
  }
});

it('never reads a dispatched command with no exit as finished', async () => {
  answerExec(() => ({ kind: 'outcome_unknown' }));
  const screen = await render();
  try {
    screen.changeTextByTestId('service-command.input', 'pnpm db:seed');
    await vi.waitFor(() =>
      expect(
        screen.findHostByTestId('service-command.run')!.props.accessibilityState
          ?.disabled,
      ).toBe(false),
    );
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() =>
      expect(screen.findHostByTestId('service-command.unknown')).not.toBeNull(),
    );
    expect(screen.findHostByTestId('service-command.lines')).toBeNull();
  } finally {
    await screen.unmount();
  }
});

 it.each(['native_effect_failed', 'action_failed', 'service_operation_unavailable'])('SV-C11 shows only the typed exec failure (%s) through the Action presenter', async errorCode => {
  answerExec(() => ({}));
  homes.answer(serverId, actionPath, { select: body => {
    const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
    return { body: { v: 1, actionId, requestId: envelope.requestId,
    execution: { ok: false, errorCode, error: 'foreign diagnostic prose',
      ...(errorCode !== 'action_failed' ? { failureCause: { phase: 'native.exec', errorClass: 'Error', errorCode: 'native_effect_failed', httpStatus: null } } : {}) } } }; } });
  const screen = await render();
  try {
    screen.changeTextByTestId('service-command.input', 'status');
    await vi.waitFor(() => expect(screen.findHostByTestId('service-command.run')!.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('service-command.run');
    await vi.waitFor(() => expect(screen.findHostByTestId('service-command.failed')).not.toBeNull());
    expect(screen.getTextContent()).toContain(errorCode !== 'action_failed' ? t('errors.machineNativeEffectFailed')
      : t('machineServices.command.reason.other', { service: 'web' }));
    expect(screen.getTextContent()).not.toContain('foreign diagnostic prose');
  } finally { await screen.unmount(); }
});
