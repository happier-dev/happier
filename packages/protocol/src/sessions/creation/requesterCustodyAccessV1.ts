import { createActionExecuteFailureError } from '../../actions/actionExecutionResult.js';
import type { AccessibleMachineAccessV1 } from '../../machines/machineAccessV1.js';
import { RpcError } from '../../rpc/errorIdentity.js';
import { createAccountUpgradeRequiredFailure, createPqAccountForeignMachineFailure } from './sessionMachineEncryptionAdmission.js';

/** Why a Restricted Machine refuses work that brings the person's sign-in. The App says the same through errors.restrictedMachineOperationUnsupported. */
export const RESTRICTED_MACHINE_REASON = 'restricted_machine';
export const RESTRICTED_MACHINE_MESSAGE = "Not available on this Machine. It's Restricted.";

export function createRestrictedMachineRpcErrorV1() {
  return Object.assign(new RpcError(RESTRICTED_MACHINE_MESSAGE, 'access_denied', {
    phase: 'execution_authorization', errorClass: 'RpcError', errorCode: 'access_denied',
    nativeErrorReason: RESTRICTED_MACHINE_REASON, httpStatus: null,
  }), { code: 'access_denied' as const });
}

/** Decide before preparing or sealing Account sign-in material for a Machine.
 * Only explicitly Full persistent targets may hold requester custody, including
 * the requester's own Machine. Runners receive scoped Session material instead.
 * Missing/newer/malformed access classes fail closed before the own-Machine shortcut.
 * The existing Action error projection preserves this Machine access refusal.
 * Custody carries no Account key, so an encrypted Account can't keep one on another person's Machine: the sender
 * refuses it for every encrypted Account, except for `scopedStart`: a start that seals the key of its own Run only,
 * on a Machine where the Home starts this Account without the Account key.
 */
export async function requireMachineRequesterCustodyAccessV1(input: Readonly<{
  requesterAccountId: string;
  accountEncryptionMode: 'plain' | 'e2ee' | (() => Promise<'plain' | 'e2ee'>);
  scopedStart?: boolean;
  keptStartRefusal?: string;
  machine: Readonly<{ access?: AccessibleMachineAccessV1 | null; accessClass?: unknown;
    kind?: 'persistent' | 'ephemeral_session_runner' }> | null | undefined;
}>): Promise<'unavailable' | 'local' | 'deliver'> {
  if (!input.machine) return 'unavailable';
  const refuseKeptStart = (code: string): never => {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
  };
  if (input.machine.accessClass === 'restricted' && input.keptStartRefusal) refuseKeptStart(input.keptStartRefusal);
  if (input.scopedStart && input.machine.kind !== 'ephemeral_session_runner' && input.machine.accessClass === 'restricted'
    && input.machine.access?.sessionStart === 'scoped') return 'deliver';
  if (input.machine.kind === 'ephemeral_session_runner' || input.machine.accessClass !== 'full') {
    const restricted = input.machine.kind !== 'ephemeral_session_runner' && input.machine.accessClass === 'restricted';
    if (restricted) throw createRestrictedMachineRpcErrorV1();
    throw Object.assign(new RpcError('access_denied', 'access_denied'), { code: 'access_denied' as const });
  }
  if (input.machine.access?.custodian.accountId === input.requesterAccountId) return 'local';
  const mode = typeof input.accountEncryptionMode === 'function'
    ? await input.accountEncryptionMode() : input.accountEncryptionMode;
  if (mode === 'e2ee' && input.keptStartRefusal) refuseKeptStart(input.keptStartRefusal);
  const startsScoped = input.machine.access?.sessionStart === 'scoped';
  if (mode === 'e2ee' && !(startsScoped && input.scopedStart)) throw createActionExecuteFailureError(
    startsScoped ? createPqAccountForeignMachineFailure() : createAccountUpgradeRequiredFailure());
  return 'deliver';
}
