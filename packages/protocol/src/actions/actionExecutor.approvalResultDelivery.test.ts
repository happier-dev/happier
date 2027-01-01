import { describe, expect, it, vi } from 'vitest';

import {
  ApprovalRequestV2Schema,
  type ApprovalRequest,
} from '../approvals/approvalRequestV1.js';
import { settleApprovalRequestReplayInputs } from '../approvals/approvalRequestTransition.js';
import { createActionExecutor } from './actionExecutor.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { materializeActionRequestAttributionV1 } from './actionRequestAttributionV1.js';
import { createActionExecuteFailureError } from './actionExecutionResult.js';
import type { ActionExecutorDeps } from './executor/types.js';
import type { ActionOperationSnapshotV1 } from './operations/v1.js';
import { createRpcCallError, RPC_ERROR_CODES } from '../rpc/errors.js';
import { encodeBase64 } from '../crypto/base64.js';
import { sealSessionMessageDataKeyBundle } from '../crypto/sessionDataKeyBundleWebCrypto.js';

type Delivery = NonNullable<ActionExecutorDeps['sessionSendMessage']>;
type DeliveryArgs = Parameters<Delivery>[0];

const cause = materializeActionRequestAttributionV1({
  requestRef: 'original-person-input',
  requester: { serverId: 'home', accountId: 'account' },
  persona: { serverId: 'home', sessionId: 'origin-session' },
  origin: null,
});

/**
 * Artifact persistence, origin currentness, the Session write adapter and the
 * Session sender are boundaries; admission, decision, execution and result
 * delivery settlement stay real.
 */
async function askAndDecide(
  options: Readonly<{
    deliver: (args: DeliveryArgs) => ReturnType<Delivery>;
    decision?: 'approve' | 'reject' | 'cancel';
    effectFails?: boolean;
    askingRunId?: string;
    checkFailsWith?: 'refuse' | 'ask';
    checkObservationUnavailable?: boolean;
    checkSettlement?: 'interrupted' | 'cancelled';
    /** The asking computer delivers its own answer; this is the Home's route to it, which may refuse by throwing. */
    reachComputer?: () => void;
    publicationWithoutReceipt?: true | 'afterPublishing';
    /** The deciding person's page, which goes away while the approved work runs. */
    decidingPage?: AbortController;
  }>,
) {
  let stored: ApprovalRequest | null = null;
  const effects: string[] = [];
  const deliveries: DeliveryArgs[] = [];
  const updates: ApprovalRequest['status'][] = [];
  const deps = {
    ...(options.checkFailsWith ? { actionAutomations: {
      select: async () => ({ status: 'ready' as const, subjects: [], after: [], before: [{
        automationId: 'review', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow',
        workflowRevision: 1, ownerAccountId: 'account', actionIds: ['session.title.set'],
        phase: 'before' as const, mode: 'wait' as const, onFailure: options.checkFailsWith!,
      }] }),
      start: async () => ({ runs: [{ automationId: 'review', triggerId: 'before', runId: 'failed-check' }], notices: [] }),
      wait: async () => {
        if (options.checkObservationUnavailable) {
          throw createActionExecuteFailureError({ ok: false, errorCode: 'storage_unavailable', error: 'storage_unavailable' });
        }
        if (options.checkSettlement) {
          return { state: options.checkSettlement,
            errorCode: options.checkSettlement === 'interrupted' ? 'memory_doc_not_found' : null };
        }
        return { state: 'failed' as const, errorCode: 'command_failed' };
      },
      settle: async () => {},
    } } : {}),
    approvalsCreate: async ({ request }) => {
      stored = ApprovalRequestV2Schema.parse(
        JSON.parse(JSON.stringify(request)),
      );
      return { artifactId: 'title-proposal' };
    },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request }) => {
      updates.push(request.status);
      stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request)));
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async () => true,
    sessionStateFieldSet: async ({ sessionId }) => {
      if (options.effectFails)
        return {
          ok: false,
          errorCode: 'session_not_found',
          error: 'session_not_found',
          effectAttempted: false,
        };
      effects.push(sessionId);
      options.decidingPage?.abort();
      return { ok: true };
    },
    sessionSendMessage: async (input) => {
      deliveries.push(input);
      return await options.deliver(input);
    },
  } satisfies Partial<ActionExecutorDeps>;
  const computer = createActionExecutor(deps);
  const currentAccount = { accountId: 'account', serverId: 'home', serverIdentityId: 'home' };
  const executor = options.reachComputer || options.publicationWithoutReceipt ? createActionExecutor({ ...deps,
    approvalRequestOutcomePublication: async ({ artifactId, context }) => {
      options.reachComputer?.();
      if (options.publicationWithoutReceipt === true) return { ok: true, result: { status: stored?.status } };
      const publication = await computer.replayApprovedApprovalRequest({ artifactId, currentAccount,
        callerAuthority: context.authority === 'present_user' ? 'present_user' : 'account_automation' });
      if (options.publicationWithoutReceipt === 'afterPublishing' && publication.ok) {
        return { ok: true, result: { status: stored?.status } };
      }
      return publication;
    } }) : computer;
  expect(
    await executor.execute(
      'session.title.set',
      { title: 'Review the API' },
      {
        surface: 'agent',
        authority: 'account_automation',
        serverId: 'home',
        serverIdentityId: 'home',
        runtimeAccountId: 'account',
        actionRequestId: 'title-ask',
        ...(options.askingRunId ? { runtimeRunId: options.askingRunId, runtimeRunOccurrenceId: 'asking-occurrence' } : {}),
        actionRequestAttributionV1: cause,
        defaultSessionId: 'origin-session',
        defaultSessionMachineId: 'machine',
        actionsSettings: ActionsSettingsV1Schema.parse({
          v: 1,
          actions: {
            'session.title.set': { approvalRequiredSurfaces: ['agent'] },
          },
        }),
        actionCaller: {
          kind: 'session',
          sessionId: 'origin-session',
          starterDepth: 0,
          turnDepth: 0,
        },
      },
    ),
  ).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  // The deciding person is focused on another Session; delivery still targets the asking one.
  const decide = async (decision = options.decision ?? 'approve') =>
    await executor.execute(
      'approval.request.decide',
      {
        artifactId: 'title-proposal',
        decision,
      },
      {
        surface: 'ui',
        authority: 'present_user',
        serverId: 'home',
        serverIdentityId: 'home',
        runtimeAccountId: 'account',
        defaultSessionId: 'other-focused-session',
        runtimeRunId: 'deciders-other-run',
        runtimeRunOccurrenceId: 'deciders-occurrence',
        signal: options.decidingPage?.signal,
      },
    );
  const refresh = () => createActionExecutor(deps).execute(
    'approval.request.get',
    { artifactId: 'title-proposal' },
    { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'account' },
  );
  /** The asking computer's repeat of a finished request, under whichever authority the Home stamped on the call. */
  const replay = (callerAuthority: 'present_user' | 'account_automation') => computer.replayApprovedApprovalRequest({
    artifactId: 'title-proposal', callerAuthority, currentAccount });
  /** The same repeat on the deciding device, without a person. */
  const replayFromDevice = () => executor.replayApprovedApprovalRequest({
    artifactId: 'title-proposal', callerAuthority: 'account_automation', currentAccount });
  /** What the asking computer does when its Account feed names the finished request; nobody asks for it. */
  const feedPass = () => computer.replayApprovedApprovalRequest({
    artifactId: 'title-proposal', currentAccount, publishRecordedResultForMachineId: 'machine' });
  return { decide, effects, deliveries, updates, refresh, replay, replayFromDevice, feedPass, read: () => stored };
}

describe('approval result delivery is a receipt beside the run record', () => {
  it.each([
    { askingRunId: undefined, decision: 'approve', effectFails: false, status: 'executed' },
    { askingRunId: 'first-run', decision: 'approve', effectFails: false, status: 'executed' },
    { askingRunId: 'second-run', decision: 'reject', effectFails: false, status: 'rejected' },
    { askingRunId: 'second-run', decision: 'approve', effectFails: true, status: 'failed' },
  ] as const)('publishes the $status result to its original requester ($askingRunId)', async scenario => {
    const flow = await askAndDecide({ ...scenario,
      deliver: async ({ localId }) => ({ status: 'accepted', localId }) });
    await expect(flow.decide()).resolves.toMatchObject({
      ok: true, result: { status: scenario.status, delivery: { status: 'accepted' } },
    });
    expect(flow.deliveries.map(({ sessionId, recipient, localId, message }) => ({
      sessionId, recipient, localId, status: JSON.parse(message).status,
    }))).toEqual([{ sessionId: 'origin-session', localId: 'approval-result:title-proposal',
      status: scenario.status, recipient: scenario.askingRunId
        ? { kind: 'execution_run', runId: scenario.askingRunId } : undefined,
    }]);
  });

  it('returns a finished Run refusal to the Session once using the same Pending identity', async () => {
    const flow = await askAndDecide({ askingRunId: 'finished-run', deliver: async ({ localId, recipient }) =>
      recipient ? { status: 'rejected', code: 'session_input_target_unavailable', effectAttempted: false,
        failureCause: { phase: 'session.message.pending_delivery', errorClass: 'Error',
          errorCode: 'execution_run_not_running', httpStatus: null } } : { status: 'accepted', localId },
    });
    const result = { ok: true, result: { status: 'executed', delivery: { status: 'accepted', localId: 'approval-result:title-proposal' } } };
    await expect(flow.decide()).resolves.toMatchObject(result);
    await expect(flow.decide()).resolves.toMatchObject(result);
    expect(flow.effects).toEqual(['origin-session']);
    expect(flow.deliveries.map(({ recipient, localId }) => [recipient?.runId, localId])).toEqual([
      ['finished-run', 'approval-result:title-proposal'],
      [undefined, 'approval-result:title-proposal'],
    ]);
  });

  it('keeps an uncertain Run delivery on the same route', async () => {
    const flow = await askAndDecide({ askingRunId: 'original-run', deliver: async ({ localId }) =>
      ({ status: 'outcomeUnknown', localId, code: 'account_admission_acknowledgement_failed' }),
    });
    await expect(flow.decide()).resolves.toMatchObject({ ok: true, result: { delivery: { status: 'outcomeUnknown' } } });
    expect(flow.deliveries.map(({ recipient }) => recipient?.runId)).toEqual(['original-run']);
  });

  it.each(['started', 'expired'] as const)('continues the admitted Agent acquire to the asking Session when sign-in is %s', async outcome => {
    const seed = await askAndDecide({ deliver: async input => ({ status: 'accepted', localId: input.localId }) });
    await seed.decide();
    const prior = ApprovalRequestV2Schema.parse(seed.read());
    const controller = { machineId: 'preset-controller', installationId: 'controller-installation' };
    const provider = { pluginId: 'custom.compute', localId: 'native' };
    const resource = { contributionRef: provider, schemaVersion: 1, value: { id: 'native-guest' } };
    const machine = { id: 'our-guest', homeId: 'home', custodianAccountId: 'team-owner',
      enrollmentAccountId: 'account', controller, resource, allocation: 'bound', creationState: 'active',
      desired: 'start', desiredWhen: 'now', intentRevision: 0,
      launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
    const actionId = 'machines.managed.acquire';
    const accepted = { managedId: machine.id, operation: { operationId: 'our-acquire-operation' } };
    const { delivery: _delivery, ...originated } = prior;
    // The stored receipt has passed the settlement owner, which drops the approved input.
    let request = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(ApprovalRequestV2Schema.parse({ ...originated,
      status: 'executing', execution: undefined, requestInputDigest: undefined, settledReceiptV1: undefined, actionId,
      actionArgs: { selection: { kind: 'preset', homeId: 'home', id: 'team-preset', revision: 1 },
        agentStart: { directory: { kind: 'managed' }, agentTarget: { kind: 'agent',
          identity: { pluginId: 'custom.compute', localId: 'agent' } } } },
      executionOriginV1: { ...prior.executionOriginV1, actionId },
    })), status: 'executed', execution: { ...prior.execution, ok: true, result: accepted } });
    const waiting = Promise.withResolvers<ActionOperationSnapshotV1>();
    const terminal = Promise.withResolvers<ActionOperationSnapshotV1>();
    const operation: ActionOperationSnapshotV1 = { version: 1, operationId: accepted.operation.operationId,
      revision: 2, actionId, state: 'running', scope: { accountId: 'account', machineId: controller.machineId },
      title: 'Acquire', createdAt: 1, startedAt: 1, cancellation: 'supported',
      domainRef: { kind: 'managedMachine', id: machine.id, controller, resource, bootstrapTask: {
        id: 'our-sign-in-task', taskKind: 'remote.ssh.bootstrapMachine.v1',
        prompt: { kind: 'auth.approveRemoteProvisioning', message: 'Sign in this Machine' },
      } },
    };
    const deliveries: Array<{ sessionId: string; message: unknown }> = [];
    const reads: unknown[] = [];
    const executor = createActionExecutor({
      approvalsGet: async () => request,
      approvalsUpdate: async ({ request: next }) => { request = ApprovalRequestV2Schema.parse(next); return { ok: true }; },
      managedMachineAction: async ({ actionId: id, input }) => {
        expect(id).toBe('machines.managed.get');
        expect(input).toEqual({ homeId: 'home', managedId: machine.id });
        return machine;
      },
      actionOperationAction: async ({ input }) => {
        reads.push(input);
        return { kind: 'found', operation: await (reads.length === 1 ? waiting.promise : terminal.promise) };
      },
      sessionSendMessage: async input => {
        deliveries.push({ sessionId: input.sessionId, message: JSON.parse(input.message) });
        return { status: 'accepted', localId: input.localId };
      },
    });
    const replay = () => executor.replayApprovedApprovalRequest({ artifactId: 'acquire-ask', callerAuthority: 'present_user',
      currentAccount: { accountId: 'account', serverId: 'home', serverIdentityId: 'home' } });
    expect(await replay()).toMatchObject({ ok: true, result: { execution: { ok: true, result: accepted } } });
    expect(deliveries).toHaveLength(1);
    waiting.resolve(operation);
    await vi.waitFor(() => expect(deliveries[1]).toMatchObject({ sessionId: 'origin-session', message: {
      actionId, artifactId: 'acquire-ask', managedId: machine.id, operationId: operation.operationId,
      kind: 'waiting_for_machine_sign_in',
    } }));
    terminal.resolve({ ...operation, revision: 3, settledAt: 3, ...(outcome === 'started'
      ? { state: 'succeeded', result: accepted, domainRef: { kind: 'managedMachine', id: machine.id,
        controller, resource, childSessionId: 'child-session' } }
      : { state: 'failed', domainRef: { kind: 'managedMachine', id: machine.id, controller, resource },
        error: { errorCode: 'auth_request_expired', error: 'private diagnostic',
          failureCause: { phase: 'ssh.auth.wait', errorClass: 'SystemTaskExecutionError',
            errorCode: 'auth_request_expired', httpStatus: null } } }),
    });
    await vi.waitFor(() => expect(deliveries[2]).toMatchObject({ sessionId: 'origin-session', message: {
      actionId, artifactId: 'acquire-ask', managedId: machine.id, operationId: operation.operationId,
      ...(outcome === 'started' ? { kind: 'machine_agent_session_started', sessionId: 'child-session' }
        : { kind: 'machine_sign_in_failed', errorCode: 'auth_request_expired', phase: 'ssh.auth.wait' }),
    } }));
    expect(await replay()).toMatchObject({ ok: true, result: { delivery: { status: 'accepted' } } });
    expect(deliveries).toHaveLength(3);
    expect(JSON.stringify(deliveries)).not.toContain('our-sign-in-task');
    expect(JSON.stringify(deliveries)).not.toContain('private diagnostic');
    expect(reads).toEqual([
      { serverId: 'home', machineId: controller.machineId, operationId: operation.operationId,
        waitForTerminal: true, includeManagedPrompt: true },
      { serverId: 'home', machineId: controller.machineId, operationId: operation.operationId, waitForTerminal: true },
    ]);
  });

  it('answers a run whose result the Session could not take with the run record and the refused receipt', async () => {
    const refusal = {
      phase: 'session.message.input_schema',
      errorClass: 'Error',
      errorCode: null,
      httpStatus: null,
    };
    let attempts = 0;
    const flow = await askAndDecide({
      deliver: async () => {
        if (++attempts > 1) throw new Error('socket closed on replay');
        return {
          ok: false,
          errorCode: 'session_input_target_unavailable',
          error: 'session_input_target_unavailable',
          failureCause: refusal,
        };
      },
    });
    const settled = await flow.decide();
    expect(settled).toMatchObject({
      ok: true,
      result: {
        status: 'executed',
        execution: { ok: true },
        delivery: {
          status: 'rejected',
          code: 'session_input_target_unavailable',
          failureCause: { phase: 'session.message.input_schema' },
        },
      },
    });
    expect(flow.effects).toEqual(['origin-session']);
    expect(flow.read()).toMatchObject({
      status: 'executed',
      execution: { ok: true },
    });
    // Without a person, a repeat answers with the saved receipt and sends nothing.
    expect(await flow.replay('account_automation')).toMatchObject({ ok: true, result: { status: 'executed', delivery: {
      status: 'rejected', code: 'session_input_target_unavailable', failureCause: { phase: 'session.message.input_schema' } } } });
    expect(await flow.refresh()).toMatchObject({ ok: true, result: { request: {
      status: 'executed',
      delivery: {
        status: 'rejected',
        code: 'session_input_target_unavailable',
        failureCause: { phase: 'session.message.input_schema' },
      },
    } } });
    expect(flow.effects).toEqual(['origin-session']);
    expect(flow.deliveries.map(({ sessionId, localId }) => [sessionId, localId]))
      .toEqual([['origin-session', 'approval-result:title-proposal']]);
    expect(flow.updates).toEqual(['approved', 'executing', 'executed', 'executed']);
  });

  it.each(['the deciding device', 'the asking computer'] as const)('sends a refused answer again when a person asks on %s, without a second run', async place => {
    let attempts = 0;
    const flow = await askAndDecide({ deliver: async () => {
      if (++attempts > 1) throw new Error('socket closed on the repeat');
      return { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable',
        failureCause: { phase: 'session.message.input_schema', errorClass: 'Error', errorCode: null, httpStatus: null } };
    } });
    expect(await flow.decide()).toMatchObject({ ok: true, result: { delivery: { status: 'rejected' } } });
    const unknown = { status: 'outcomeUnknown', localId: 'approval-result:title-proposal',
      code: 'session_input_settlement_outcome_unknown' };
    expect(await (place === 'the deciding device' ? flow.decide() : flow.replay('present_user')))
      .toMatchObject({ ok: true, result: { status: 'executed', delivery: unknown } });
    const repeated = ['approval-result:title-proposal', 'approval-result:title-proposal'];
    expect(flow.deliveries.map(({ localId }) => localId)).toEqual(repeated);
    expect(flow.deliveries[1]!.message).toBe(flow.deliveries[0]!.message);
    expect(flow.effects).toEqual(['origin-session']);
    // Reading the request, or a repeat without a person, never sends.
    expect(await flow.refresh()).toMatchObject({ ok: true, result: { request: { status: 'executed', delivery: unknown } } });
    expect(await flow.replay('account_automation')).toMatchObject({ ok: true, result: { delivery: unknown } });
    expect(flow.deliveries.map(({ localId }) => localId)).toEqual(repeated);
    expect(flow.effects).toEqual(['origin-session']);
  });

  it.each([
    { receipt: 'a refusal because the route was away', sends: 2, first: async () => ({
      ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }) },
    { receipt: 'an unknown outcome', sends: 1, first: async () => { throw new Error('socket closed after dispatch'); } },
    { receipt: 'a refusal of the message itself', sends: 1, first: async () => ({
      ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable',
      failureCause: { phase: 'session.message.input_schema', errorClass: 'Error', errorCode: null, httpStatus: null } }) },
    { receipt: 'an archived Session', sends: 1, first: async () => ({ status: 'rejected', code: 'session_input_archived' }) },
  ] as const)('lets the asking computer repeat $receipt: $sends sends in all', async ({ first, sends }) => {
    let attempts = 0;
    const flow = await askAndDecide({ deliver: async ({ localId }) =>
      ++attempts === 1 ? await first() : { status: 'accepted', localId: localId! } });
    await flow.decide();
    const refused = flow.read()!.v === 2 ? ApprovalRequestV2Schema.parse(flow.read()).delivery : undefined;
    expect(refused?.status).toMatch(/^(rejected|outcomeUnknown)$/u);
    for (let pass = 0; pass < 2; pass++) await flow.feedPass();
    expect(flow.deliveries.map(({ localId }) => localId)).toEqual(Array(sends).fill('approval-result:title-proposal'));
    expect(flow.read()).toMatchObject({ status: 'executed', delivery: sends === 2 ? { status: 'accepted' } : refused });
    expect(flow.effects).toEqual(['origin-session']);
  });

  it.each([['approve', 'executed'], ['reject', 'rejected']] as const)(
    'sends the %s result once when the computer acknowledges the decision without a delivery receipt',
    async (decision, status) => {
      const localId = 'approval-result:title-proposal';
      const delivery = { status: 'accepted', localId } as const;
      const flow = await askAndDecide({ decision, publicationWithoutReceipt: true, deliver: async () => delivery });
      expect(await flow.decide()).toMatchObject({ ok: true, result: { status, delivery } });
      expect(flow.read()).toMatchObject({ status, delivery });
      expect(await flow.decide()).toMatchObject({ ok: true, result: { status, delivery } });
      expect(flow.deliveries).toMatchObject([{ sessionId: 'origin-session', localId }]);
    },
  );

  it('keeps one encrypted result when the computer sends before acknowledging without a receipt', async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const attemptedCiphertexts: string[] = [];
    const admitted = new Map<string, string>();
    const flow = await askAndDecide({
      decision: 'reject',
      publicationWithoutReceipt: 'afterPublishing',
      deliver: async ({ localId, message }) => {
        if (!localId) throw new Error('Approval result reached Pending without a local ID');
        const ciphertext = encodeBase64(await sealSessionMessageDataKeyBundle(message, key), 'base64');
        attemptedCiphertexts.push(ciphertext);
        // Home's Pending transport rejects different bytes at the same input identity.
        if (admitted.has(localId)) return { status: 'rejected', code: 'session_input_idempotency_conflict' };
        admitted.set(localId, ciphertext);
        return { status: 'accepted', localId };
      },
    });
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'rejected' } });
    expect(new Set(attemptedCiphertexts).size).toBe(2);
    expect([...admitted.keys()]).toEqual(['approval-result:title-proposal']);
  });

  describe('when the Home refuses the call to the asking computer before forwarding it', () => {
    // The real Home answers with these two causes in registerSocketRpcHandlers.authorizationRace and the app's real-Home suite.
    const refusedByHome = (errorCode: 'machine_unavailable' | 'access_denied') => createRpcCallError({ error: 'Forbidden',
      errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false,
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode, httpStatus: 403 } });
    const unsure = { status: 'outcomeUnknown', localId: 'approval-result:title-proposal',
      code: 'session_input_settlement_outcome_unknown' };

    it.each(['computer catch-up', 'device replay', 'automation replay'] as const)(
      'delivers once through %s after Home refused the offline route', async (first) => {
        let offline = true;
        const flow = await askAndDecide({
          deliver: async ({ localId }) => ({ status: 'accepted', localId }),
          reachComputer: () => { if (offline) throw refusedByHome('machine_unavailable'); },
        });
        const notSent = { status: 'rejected', code: 'session_input_target_unavailable',
          failureCause: { phase: 'rpc.admission.machine', errorCode: 'machine_unavailable' } };
        for (let press = 0; press < 2; press++) {
          expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'executed', delivery: notSent } });
        }
        expect(flow.read()).toMatchObject({ status: 'executed', delivery: notSent });
        expect(flow.deliveries).toEqual([]);

        offline = false;
        const delivered = { status: 'executed', delivery: { status: 'accepted', localId: 'approval-result:title-proposal' } };
        if (first === 'computer catch-up') {
          await flow.feedPass();
          expect(flow.read()).toMatchObject(delivered);
        } else if (first === 'device replay') {
          expect(await flow.replayFromDevice()).toMatchObject({ ok: true, result: delivered });
        } else {
          expect(await flow.replay('account_automation')).toMatchObject({ ok: true, result: delivered });
        }
        for (let pass = 0; pass < 2; pass++) await flow.feedPass();
        expect(await flow.replayFromDevice()).toMatchObject({ ok: true, result: delivered });
        expect(await flow.replay('account_automation')).toMatchObject({ ok: true, result: delivered });
        expect(await flow.decide()).toMatchObject({ ok: true, result: delivered });
        expect(flow.deliveries.map(({ localId }) => localId)).toEqual(['approval-result:title-proposal']);
        expect(flow.effects).toEqual(['origin-session']);
      },
    );

    it('delivers once when Send again overlaps the asking computer catching up', async () => {
      let offline = true;
      const catchUpEnteredPending = Promise.withResolvers<void>();
      const resendEnteredPending = Promise.withResolvers<void>();
      const admitted = new Set<string>();
      const localId = 'approval-result:title-proposal';
      const flow = await askAndDecide({
        reachComputer: () => { if (offline) throw refusedByHome('machine_unavailable'); },
        deliver: async (input) => {
          expect(input.localId).toBe(localId);
          if (flow.deliveries.length === 1) {
            catchUpEnteredPending.resolve();
            await resendEnteredPending.promise;
          } else {
            expect(admitted.size).toBe(0);
            resendEnteredPending.resolve();
          }
          if (admitted.has(localId)) return { status: 'alreadyAccepted', localId };
          admitted.add(localId);
          return { status: 'accepted', localId };
        },
      });
      await flow.decide();
      offline = false;

      const catchUp = flow.feedPass();
      await Promise.race([
        catchUpEnteredPending.promise,
        catchUp.then(() => { throw new Error('Catch-up returned without reaching Pending'); }),
      ]);
      const resend = flow.decide().finally(() => resendEnteredPending.resolve());
      const [, repeated] = await Promise.all([catchUp, resend]);

      expect(repeated).toMatchObject({ ok: true, result: { status: 'executed', delivery: { localId } } });
      expect(flow.deliveries.map(({ localId: id }) => id)).toEqual([localId, localId]);
      expect([...admitted]).toEqual([localId]);
      expect(flow.effects).toEqual(['origin-session']);
    });

    it('keeps the result undelivered when the Session sender refuses withdrawn access on return', async () => {
      const denied = { status: 'rejected', code: 'session_input_unauthorized', effectAttempted: false,
        failureCause: { phase: 'session.input.machine_drive_reach', errorClass: 'HttpStatusError',
          errorCode: 'machine_reach_denied', httpStatus: 403 } } as const;
      const flow = await askAndDecide({ deliver: async () => denied,
        reachComputer: () => { throw refusedByHome('machine_unavailable'); } });
      await flow.decide();
      for (let pass = 0; pass < 2; pass++) await flow.feedPass();
      expect(await flow.refresh()).toMatchObject({ ok: true, result: { request: { status: 'executed', delivery: denied } } });
      expect(flow.deliveries.map(({ localId }) => localId)).toEqual(['approval-result:title-proposal']);
      expect(flow.effects).toEqual(['origin-session']);
    });

    it('keeps a refusal for withdrawn access as unsure', async () => {
      const flow = await askAndDecide({ deliver: async ({ localId }) => ({ status: 'accepted', localId: localId! }),
        reachComputer: () => { throw refusedByHome('access_denied'); } });
      expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'executed', delivery: unsure } });
      expect(flow.read()).toMatchObject({ delivery: unsure });
      expect(flow.deliveries).toEqual([]);
    });

    it('leaves a call the Home had no connection for to a person: no repeat without one, then one delivery', async () => {
      let connected = false;
      const calls: string[] = [];
      const flow = await askAndDecide({ deliver: async ({ localId }) => ({ status: 'accepted', localId: localId! }),
        reachComputer: () => { calls.push('call'); if (!connected) throw createRpcCallError({ error: 'RPC method not available',
          errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }); } });
      expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
      connected = true;
      await flow.replayFromDevice();
      await flow.replay('account_automation');
      expect({ calls: calls.length, sent: flow.deliveries.length }).toEqual({ calls: 1, sent: 0 });
      // The asking computer can answer with the same code, so nobody can say that it got nothing.
      expect(flow.read()).toMatchObject({ status: 'executed', delivery: unsure });

      for (let press = 0; press < 2; press++) {
        expect(await flow.decide()).toMatchObject({ ok: true, result: { delivery: { status: 'accepted' } } });
      }
      expect(flow.deliveries.map(({ localId }) => localId)).toEqual(['approval-result:title-proposal']);
      expect({ calls: calls.length, effects: flow.effects }).toEqual({ calls: 2, effects: ['origin-session'] });
    });

    it('keeps an earlier copy that may have arrived as unsure when the Session sender has no connection either', async () => {
      let attempts = 0;
      const flow = await askAndDecide({ deliver: async () => {
        if (++attempts === 1) throw new Error('socket closed after dispatch');
        return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, error: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE };
      } });
      for (let press = 0; press < 2; press++) {
        expect(await flow.decide()).toMatchObject({ ok: true, result: { delivery: unsure } });
      }
      expect({ attempts, stored: flow.read() }).toMatchObject({ attempts: 2, stored: { delivery: unsure } });
    });

    it('keeps an earlier copy that may have arrived as unsure', async () => {
      const failures = [new Error('socket closed after dispatch'), refusedByHome('machine_unavailable')];
      const flow = await askAndDecide({ deliver: async ({ localId }) => ({ status: 'accepted', localId: localId! }),
        reachComputer: () => { throw failures.shift()!; } });
      expect(await flow.decide()).toMatchObject({ ok: true, result: { delivery: unsure } });
      expect(await flow.decide()).toMatchObject({ ok: true, result: { delivery: unsure } });
      expect(failures).toEqual([]);
      expect(flow.read()).toMatchObject({ delivery: unsure });
    });
  });

  it('still tells the asking Session the result when the deciding person leaves before it is sent', async () => {
    const flow = await askAndDecide({
      decidingPage: new AbortController(),
      deliver: async (input) => {
        // The Session sender stops, as a transport does, when its caller's signal has ended.
        input.signal?.throwIfAborted();
        input.context?.signal?.throwIfAborted();
        return { status: 'accepted', localId: input.localId };
      },
    });
    await flow.decide();
    expect(flow.effects).toEqual(['origin-session']);
    expect(flow.read()).toMatchObject({
      status: 'executed',
      delivery: { status: 'accepted', localId: 'approval-result:title-proposal' },
    });
  });

  // What the receiving computer's RPC owner reports when the caller withdraws, and when the computer itself goes away.
  const callerLeft = Object.assign(new Error('caller left'), { rpcErrorCode: 'SOCKET_RPC_ABORTED' });
  const computerStops = Object.assign(new Error('computer stops'), { code: 'RPC_TARGET_TRANSPORT_DISCONNECTED' });
  it.each([
    { role: 'decides', end: callerLeft, stops: false }, { role: 'only starts the approved work', end: callerLeft, stops: false },
    { role: 'decides', end: computerStops, stops: true }, { role: 'only starts the approved work', end: computerStops, stops: true },
  ] as const)(
    'approved work of the person who $role, after "$end.message": stopped is $stops', async ({ role, end, stops }) => {
      let stored: ApprovalRequest | null = null;
      const page = new AbortController();
      const checks: Array<Readonly<{ stopped: boolean; admitted: boolean | undefined }>> = [];
      const sender: Delivery = async ({ context, localId }) => {
        if (localId?.startsWith('approval-result:')) return { status: 'accepted', localId };
        page.abort(end);
        checks.push({ stopped: context?.signal?.aborted !== false, admitted: await context?.verifyMachineAdmissionCurrent?.() });
        return { status: 'accepted', localId: 'sent' };
      };
      const executor = createActionExecutor({
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'send' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
        isApprovalExecutionOriginCurrent: async () => true,
        sessionSendMessage: sender,
      });
      const home = { serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account' };
      const asked = await executor.execute('session.message.send', { sessionId: 'destination', message: 'hello' }, {
        ...home, surface: 'agent', authority: 'account_automation', actionRequestId: 'send-ask',
        actionRequestAttributionV1: cause, defaultSessionId: 'origin-session', defaultSessionMachineId: 'machine',
        callerPermissionMode: 'yolo', causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        sessionInputSource: { sourceSessionId: 'origin-session', sourceTurnId: 'turn', via: 'action' },
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'session.message.send': { approvalRequiredSurfaces: ['agent'] } } }),
        actionCaller: { kind: 'session', sessionId: 'origin-session', starterDepth: 0, turnDepth: 0 },
      });
      expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      const ingress = {
        signal: page.signal,
        machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account', machineId: 'machine',
          installationId: 'installation', role: 'manage' as const, encryptionMode: 'plain' as const },
        // The receiving Machine ties its admission to the caller's request.
        verifyMachineAdmissionCurrent: async () => !page.signal.aborted,
      };
      if (role === 'decides') {
        await executor.execute('approval.request.decide', { artifactId: 'send', decision: 'approve' },
          { ...home, ...ingress, surface: 'ui', authority: 'present_user' });
      } else {
        stored = ApprovalRequestV2Schema.parse({ ...ApprovalRequestV2Schema.parse(stored), status: 'approved',
          decision: { kind: 'approve', decidedAtMs: Date.now(), authority: 'present_user' } });
        await executor.replayApprovedApprovalRequest({ artifactId: 'send', signal: page.signal, callerAuthority: 'present_user',
          currentAccount: { accountId: 'account', serverId: 'home', serverIdentityId: 'home' } }, ingress);
      }
      expect(checks, JSON.stringify(stored)).toEqual([{ stopped: stops, admitted: !stops }]);
      if (!stops) expect(stored).toMatchObject({ status: 'executed', execution: { ok: true }, delivery: { status: 'accepted' } });
    });

  it('records a Session start refusal after admission without losing the executed approval', async () => {
    const flow = await askAndDecide({ deliver: async ({ localId }) => ({
      status: 'failed',
      localId,
      code: 'resume_failed',
      admissionResult: { status: 'accepted', localId },
      errorDetail: { kind: 'launch_error', code: 'agent_signed_out', message: 'The Agent is signed out.' },
    }) });
    const delivery = { status: 'rejected', code: 'session_input_target_unavailable',
      failureCause: { phase: 'approval.result.delivery', errorCode: 'agent_signed_out' } };
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'executed', delivery } });
    expect(await flow.refresh()).toMatchObject({ ok: true, result: { request: { status: 'executed', delivery } } });
    expect(flow.effects).toEqual(['origin-session']);
  });

  it('keeps the typed Agent refusal thrown as a public Action failure', async () => {
    const flow = await askAndDecide({ deliver: async () => {
      throw createActionExecuteFailureError({
        ok: false, errorCode: 'resume_failed', error: 'Could not start the Session',
        effectAttempted: false,
        details: { errorDetail: { kind: 'launch_error', code: 'agent_signed_out', message: 'Sign in' } },
      });
    } });
    const delivery = { status: 'rejected', code: 'session_input_target_unavailable',
      failureCause: { errorCode: 'agent_signed_out' } };
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'executed', delivery } });
    expect(await flow.refresh()).toMatchObject({ ok: true, result: { request: { status: 'executed', delivery } } });
  });

  it('keeps an unknown Session-sender code as a refused receipt with its cause, and a lost acknowledgement as unknown', async () => {
    const unreachable = await askAndDecide({
      deliver: async () => ({
        ok: false,
        errorCode: 'machine_unreachable',
        error: 'machine_unreachable',
      }),
    });
    expect(await unreachable.decide()).toMatchObject({
      ok: true,
      result: {
        status: 'executed',
        delivery: {
          status: 'rejected',
          code: 'session_input_target_unavailable',
          failureCause: { phase: 'approval.result.delivery' },
        },
      },
    });
    const lost = await askAndDecide({
      deliver: async () => {
        throw new Error('socket closed');
      },
    });
    expect(await lost.decide()).toMatchObject({
      ok: true,
      result: {
        status: 'executed',
        delivery: {
          status: 'outcomeUnknown',
          localId: 'approval-result:title-proposal',
          code: 'session_input_settlement_outcome_unknown',
        },
      },
    });
    expect(await lost.refresh()).toMatchObject({ ok: true, result: { request: {
      status: 'executed',
      delivery: {
        status: 'outcomeUnknown',
        localId: 'approval-result:title-proposal',
        code: 'session_input_settlement_outcome_unknown',
      },
    } } });
    expect(lost.updates).toEqual(['approved', 'executing', 'executed', 'executed']);
    expect(lost.effects).toEqual(['origin-session']);
    // A sender that throws its typed refusal keeps it as the refused receipt.
    const thrownRefusal = await askAndDecide({ deliver: async () => {
      throw { ok: false, errorCode: 'session_input_target_update_required', error: 'session_input_target_update_required' };
    } });
    expect(await thrownRefusal.decide()).toMatchObject({ ok: true, result: { status: 'executed',
      delivery: { status: 'rejected', code: 'session_input_target_update_required' } } });
  });

  it.each([
    [
      'accepted',
      { status: 'accepted', localId: 'approval-result:title-proposal' },
    ],
    [
      'held on the Machine path',
      {
        status: 'held',
        localId: 'approval-result:title-proposal',
        code: 'session_input_target_unavailable',
      },
    ],
  ] as const)(
    'answers and retains a %s delivery with one receipt update',
    async (_label, receipt) => {
      const flow = await askAndDecide({ deliver: async () => receipt });
      expect(await flow.decide()).toMatchObject({
        ok: true,
        result: {
          status: 'executed',
          execution: { ok: true },
          delivery: receipt,
        },
      });
      expect(await flow.refresh()).toMatchObject({ ok: true, result: { request: { status: 'executed', delivery: receipt } } });
      expect(flow.updates).toEqual(['approved', 'executing', 'executed', 'executed']);
    },
  );

  it('retains the initial person-Stop delivery receipt alongside the executed approval', async () => {
    const receipt = { status: 'held', localId: 'approval-result:title-proposal',
      code: 'session_input_target_unavailable', failureCause: { phase: 'session.message.send',
        errorClass: 'Error', errorCode: 'held_by_person', httpStatus: null } } as const;
    const flow = await askAndDecide({ deliver: async () => receipt });
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'executed', delivery: receipt } });
    expect(flow.read()).toMatchObject({ status: 'executed', execution: { ok: true }, delivery: receipt });
  });

  it('delivers a failed execution to the requesting Session', async () => {
    const failed = await askAndDecide({
      effectFails: true,
      deliver: async (input) => ({
        status: 'accepted',
        localId: input.localId,
      }),
    });
    expect(await failed.decide()).toMatchObject({
      ok: true,
      result: { status: 'failed', execution: { ok: false }, delivery: { status: 'accepted' } },
    });
    expect(failed.effects).toEqual([]);
  });

  it.each([['reject', 'rejected'], ['cancel', 'canceled']] as const)(
    'delivers a %s decision to the requesting Session without executing the action',
    async (decision, status) => {
      const flow = await askAndDecide({
        decision,
        deliver: async (input) => ({ status: 'accepted', localId: input.localId }),
      });
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await flow.decide()).toMatchObject({ ok: true, result: { status, delivery: { status: 'accepted' } } });
      }
      expect(flow.effects).toEqual([]);
      expect(flow.deliveries.map(({ sessionId, localId, message }) => ({ sessionId, localId, payload: JSON.parse(message) })))
        .toEqual([{ sessionId: 'origin-session', localId: 'approval-result:title-proposal',
          payload: { artifactId: 'title-proposal', actionId: 'session.title.set', ok: true, status } }]);
    });

  it.each([['refuse', 'failed'], ['ask', 'rejected']] as const)(
    'delivers terminal %s check settlement to the requesting Session', async (onFailure, status) => {
      const flow = await askAndDecide({ checkFailsWith: onFailure,
        deliver: async input => ({ status: 'accepted', localId: input.localId }) });
      if (onFailure === 'ask') {
        expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'open' } });
        expect(flow.deliveries).toEqual([]);
      }
      expect(await flow.decide(onFailure === 'ask' ? 'reject' : 'approve')).toMatchObject({
        ok: true, result: { status, delivery: { status: 'accepted' } },
      });
      expect(flow.effects).toEqual([]);
      expect(flow.deliveries).toEqual([expect.objectContaining({ sessionId: 'origin-session',
        localId: 'approval-result:title-proposal' })]);
      expect(JSON.parse(flow.deliveries[0]!.message)).toMatchObject({
        artifactId: 'title-proposal',
        actionId: 'session.title.set',
        status,
        execution: {
          ok: false,
          effectAttempted: false,
          errorCode: 'action_interception_rejected',
          details: { message: 'command_failed' },
        },
      });
  });

  it('offers an explicit override when an ask check ends without a verdict', async () => {
    const flow = await askAndDecide({ checkFailsWith: 'ask', checkSettlement: 'interrupted',
      deliver: async input => ({ status: 'accepted', localId: input.localId }) });
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'open' } });
    expect(flow.read()).toMatchObject({ automaticChecks: { phase: 'override', results: [
      { runId: 'failed-check', outcome: 'unavailable', reason: 'memory_doc_not_found' },
    ] } });
    expect(flow.effects).toEqual([]);
    expect(flow.deliveries).toEqual([]);
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(flow.effects).toEqual(['origin-session']);
  });

  it.each([
    { checkSettlement: 'interrupted', checkFailsWith: 'refuse', outcome: 'unavailable', reason: 'memory_doc_not_found' },
    { checkSettlement: 'cancelled', checkFailsWith: 'ask', outcome: 'canceled', reason: 'workflow_failed' },
  ] as const)('refuses a $checkSettlement Run with $checkFailsWith policy without executing the Action', async (scenario) => {
    const flow = await askAndDecide({ ...scenario,
      deliver: async input => ({ status: 'accepted', localId: input.localId }) });
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'failed' } });
    expect(flow.effects).toEqual([]);
    expect(flow.read()).toMatchObject({ automaticChecks: { phase: 'refused', results: [
      { runId: 'failed-check', outcome: scenario.outcome, reason: scenario.reason },
    ] } });
    expect(JSON.parse(flow.deliveries[0]!.message)).toMatchObject({ execution: {
      errorCode: 'action_interception_rejected', effectAttempted: false, details: { message: scenario.reason },
    } });
  });

  it('retains the Run observation refusal in the approval and requester result', async () => {
    const flow = await askAndDecide({ checkFailsWith: 'ask', checkObservationUnavailable: true,
      deliver: async input => ({ status: 'accepted', localId: input.localId }) });
    expect(await flow.decide()).toMatchObject({ ok: true, result: { status: 'failed', delivery: { status: 'accepted' } } });
    expect(flow.effects).toEqual([]);
    expect(flow.read()).toMatchObject({ automaticChecks: { phase: 'refused', results: [
      { runId: 'failed-check', outcome: 'unavailable', reason: 'storage_unavailable' },
    ] } });
    expect(JSON.parse(flow.deliveries[0]!.message)).toMatchObject({ execution: {
      errorCode: 'action_interception_rejected', effectAttempted: false, details: { message: 'storage_unavailable' },
    } });
  });
});
