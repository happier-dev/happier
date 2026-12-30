import type { ActionExecuteFailure, ActionExecuteResult, ActionExecutorContext, ManagedMachineFullV1 } from '@happier-dev/protocol';
import type { ActionOperationGetV2Request } from '@happier-dev/protocol/actions/operations/v1';
import { ManagedMachineActionOutputSchemasV1, unwrapManagedMachineReadV1, waitForMachineSetupOperationV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { applyManagedMachineEnrollmentIsolationPolicy, prepareManagedMachineSetupApplyInput } from '@happier-dev/cli-common/machines/managed';
import { dispatchLocalManagedMachineAgentIsolation, dispatchLocalManagedMachineSetup, dispatchLocalManagedMachineSetupPlan } from '@/api/externalActionExecutionAuthorization';
import { openManagedMachineRead, readManagedMachineReads } from '@/machines/managed/readManagedMachine';

type LocalSetupDispatch = Omit<Parameters<typeof dispatchLocalManagedMachineSetup>[0], 'input' | 'custodianAccountId'>;
type CreationSetupMachine = Pick<ManagedMachineFullV1, 'homeId' | 'custodianAccountId' | 'enrolledMachineId' | 'preset' | 'machineSetup'>;

/** Applies a creation's admitted setup under this installation's own sign-in, for a controller or the computer itself. */
export async function applyLocalManagedCreationSetup(input: LocalSetupDispatch & Readonly<{
  machine: CreationSetupMachine;
}>): Promise<ActionExecuteResult> {
  const { machine, ...dispatch } = input;
  if (!machine.enrolledMachineId || !machine.preset || !machine.machineSetup)
    return { ok: false, errorCode: 'intent_changed', error: 'intent_changed' };
  const creation = { preset: machine.preset, setup: machine.machineSetup.setup };
  const local = { ...dispatch, custodianAccountId: machine.custodianAccountId };
  const apply = await prepareManagedMachineSetupApplyInput({
    target: { homeId: machine.homeId, machineId: machine.enrolledMachineId }, creation,
    readPlan: plan => dispatchLocalManagedMachineSetupPlan({ ...local, input: plan, retainedCreationSetup: creation }),
  });
  return 'ok' in apply ? apply : await dispatchLocalManagedMachineSetup({ ...local, input: apply });
}

/**
 * A computer its Home created has no controller to set it up, so it finishes its own creation: a server first keeps its
 * credentials from the Agent, then any unfinished setup runs.
 * Creating it from the Preset was the consent, so naming that creation runs both without asking again.
 * The same request id joins the setup an earlier attempt started. Returns setup's failure, or null when it may start work.
 */
export async function finishOwnCreationSetup(input: Pick<LocalSetupDispatch, 'credentials' | 'serverHttpBaseUrl' | 'isCurrent'>
  & Readonly<{
    homeId: string; machineId: string; requestId: string; signal: AbortSignal;
    observeOperation(request: ActionOperationGetV2Request): Promise<unknown>;
  }>): Promise<ActionExecuteFailure | null> {
  const { homeId, machineId, credentials, serverHttpBaseUrl, signal } = input;
  const read = (await readManagedMachineReads({ credentials, serverHttpBaseUrl, homeId, enrolledMachineId: machineId, signal }))[0];
  if (!read) return null;
  const { creationRequestId } = unwrapManagedMachineReadV1(read);
  // A Run assigned to an existing computer inherits no setup from its previous creation.
  // Older Homes can omit the request id. In that case the continuation still needs Home's proof.
  if (creationRequestId !== undefined && creationRequestId !== input.requestId) return null;
  const machine = await openManagedMachineRead({ credentials, serverHttpBaseUrl, read, signal });
  if (machine.controller) return null;
  const context: ActionExecutorContext = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
    actionRequestId: input.requestId, serverIdentityId: homeId, signal };
  const local = { context, credentials, serverHttpBaseUrl, isCurrent: input.isCurrent,
    managedContinuation: { managedId: machine.id, creationRequestId: input.requestId, expectedIntentRevision: machine.intentRevision } };
  try {
    await applyManagedMachineEnrollmentIsolationPolicy({ machine, dispatch: request => dispatchLocalManagedMachineAgentIsolation({
      ...local, ...request, homeId, custodianAccountId: machine.custodianAccountId }) });
  } catch (error) {
    signal.throwIfAborted();
    return { ok: false, ...normalizeActionExecutorThrownError(error) };
  }
  const state = machine.machineSetup?.state;
  if (!state || state === 'succeeded' || state === 'skipped') return null;
  const applied = await applyLocalManagedCreationSetup({ machine, ...local });
  if (!applied.ok) return applied;
  const receipt = ManagedMachineActionOutputSchemasV1['machines.setup.apply'].parse(applied.result);
  return await waitForMachineSetupOperationV1(receipt.operationId, input.observeOperation);
}
