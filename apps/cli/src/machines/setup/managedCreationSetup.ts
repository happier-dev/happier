import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ManagedMachineFullV1 } from '@happier-dev/protocol';
import type { ActionOperationGetV2Request } from '@happier-dev/protocol/actions/operations/v1';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1, waitForMachineSetupOperationV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { applyManagedMachineEnrollmentIsolationPolicy, prepareManagedMachineSetupApplyInput } from '@happier-dev/cli-common/machines/managed';
import { dispatchLocalManagedMachineAgentIsolation, dispatchLocalManagedMachineSetup, dispatchLocalManagedMachineSetupPlan } from '@/api/externalActionExecutionAuthorization';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { ManagedMachineControllerError } from '@/machines/managed/controllerErrors';
import { openManagedMachineRead, readManagedMachineReads } from '@/machines/managed/readManagedMachine';

type LocalSetupDispatch = Omit<Parameters<typeof dispatchLocalManagedMachineSetup>[0], 'input' | 'custodianAccountId'>;
type CreationSetupMachine = Pick<ManagedMachineFullV1, 'homeId' | 'custodianAccountId' | 'enrolledMachineId' | 'preset' | 'machineSetup'>;

/** Applies a creation's admitted setup under this installation's own sign-in, for a controller or the computer itself. */
export async function applyLocalManagedCreationSetup(input: LocalSetupDispatch & Readonly<{
  machine: CreationSetupMachine;
}>): Promise<ActionExecuteResult> {
  const { machine, ...dispatch } = input;
  if (!machine.enrolledMachineId || !machine.machineSetup || (!machine.preset && !dispatch.managedContinuation))
    return { ok: false, errorCode: 'intent_changed', error: 'intent_changed' };
  const creation = machine.preset ? { preset: machine.preset, setup: machine.machineSetup.setup } : { oneOff: true as const };
  const local = { ...dispatch, custodianAccountId: machine.custodianAccountId };
  const apply = await prepareManagedMachineSetupApplyInput({
    target: { homeId: machine.homeId, machineId: machine.enrolledMachineId }, creation,
    readPlan: plan => dispatchLocalManagedMachineSetupPlan({ ...local, input: plan, retainedCreationSetup: creation }),
  });
  return 'ok' in apply ? apply : await dispatchLocalManagedMachineSetup({ ...local, input: apply });
}

type OwnCreationSetupResult = Readonly<{ homeCreation: boolean; failure: ActionExecuteFailure | null }>;

/**
 * A computer without a controller finishes the setup from its own creation. The request id joins an earlier attempt.
 * The App applies the enrollment policies for a computer it creates. Here they belong to the computer its Home made.
 */
export async function finishOwnCreationSetup(input: Pick<LocalSetupDispatch, 'credentials' | 'serverHttpBaseUrl' | 'isCurrent'>
  & Readonly<{
    homeId: string; machineId: string; requestId: string; signal: AbortSignal;
    observeOperation(request: ActionOperationGetV2Request): Promise<unknown>;
    startup?: true;
  }>): Promise<OwnCreationSetupResult> {
  const { homeId, machineId, credentials, serverHttpBaseUrl, signal } = input;
  const read = (await readManagedMachineReads({ credentials, serverHttpBaseUrl, homeId, enrolledMachineId: machineId, signal }))[0];
  if (!read) return { homeCreation: false, failure: null };
  const structural = unwrapManagedMachineReadV1(read);
  const { creationRequestId, homeCreation } = structural;
  const outcome = (failure: ActionExecuteFailure | null = null): OwnCreationSetupResult =>
    ({ homeCreation: homeCreation?.pending === true, failure });
  // A Run assigned to an existing computer inherits no setup from its previous creation.
  // Older Homes can omit the request id. In that case the continuation still needs Home's proof.
  if (creationRequestId !== undefined && creationRequestId !== input.requestId) return { homeCreation: false, failure: null };
  if (structural.controller) return outcome();
  const requireAccountAuthorship = structural.preset?.contentEncryptionMode === 'e2ee';
  let machine: ManagedMachineFullV1;
  try {
    if (requireAccountAuthorship && structural.custodianAccountId !== readAccountIdFromToken(credentials.token)) {
      throw new ManagedMachineControllerError('permission_denied');
    }
    machine = await openManagedMachineRead({ credentials, serverHttpBaseUrl, read, signal, requireAccountAuthorship });
  } catch (error) {
    signal.throwIfAborted();
    return outcome({ ok: false, ...normalizeActionExecutorThrownError(error, undefined,
      error instanceof ManagedMachineControllerError ? error.code : undefined), effectAttempted: false });
  }
  const context: ActionExecutorContext = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
    actionRequestId: input.requestId, serverIdentityId: homeId, signal };
  const local = { context, credentials, serverHttpBaseUrl, isCurrent: input.isCurrent,
    managedContinuation: { managedId: machine.id, creationRequestId: input.requestId, expectedIntentRevision: machine.intentRevision } };
  if (!input.startup || homeCreation?.pending) {
    try {
      await applyManagedMachineEnrollmentIsolationPolicy({ machine, dispatch: request => dispatchLocalManagedMachineAgentIsolation({
        ...local, ...request, homeId, custodianAccountId: machine.custodianAccountId }) });
    } catch (error) {
      signal.throwIfAborted();
      return outcome({ ok: false, ...normalizeActionExecutorThrownError(error) });
    }
  }
  const state = machine.machineSetup?.state;
  if (!state || state === 'succeeded' || state === 'skipped') return outcome();
  if (input.startup && !homeCreation?.pending && state === 'failed') return outcome();
  const applied = await applyLocalManagedCreationSetup({ machine, ...local });
  if (!applied.ok) return outcome(applied);
  const receipt = ManagedMachineActionOutputSchemasV1['machines.setup.apply'].parse(applied.result);
  return outcome(await waitForMachineSetupOperationV1(receipt.operationId, input.observeOperation));
}
