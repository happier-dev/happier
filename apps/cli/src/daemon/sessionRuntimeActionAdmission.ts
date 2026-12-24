import type { RuntimeActionIdV1 } from '@happier-dev/protocol';
import { requiredMachineRoleForBrowserAction } from '@happier-dev/protocol/actions/browserMachineRole';
import { resolveRuntimeActionExecutionFamily } from '@happier-dev/protocol/actions/executor/dispatch';

import type { RpcHandlerContext } from '@/api/rpc/types';
import { runsWithoutRequesterSignIn } from './sessionEncryption/requesterSessionAccountContextCustody';
import type { TrackedSession } from './types';

type MachineAdmission = NonNullable<RpcHandlerContext['machineAdmission']>;

/** Session control ingress consumes private custody already decided at Machine admission. No admission is the Machine owner. */
export function canExecuteSessionRuntimeAction(
  action: Readonly<{ actionId: RuntimeActionIdV1; input: unknown }>,
  resolveAdmission: () => Readonly<{ role?: MachineAdmission['role'] }> | undefined,
): boolean {
  if (requiredMachineRoleForBrowserAction(action.actionId, action.input) !== 'manage') return true;
  const admission = resolveAdmission();
  return !admission || admission.role === 'manage';
}

/**
 * Who a Browser or desktop Action of a guest's Session acts for when their sign-in isn't here: that person, as the Home
 * named them in the signed start, with what every guest may do. It carries no sign-in, so what needs one stays refused.
 * The start doesn't name a Machine role, so a guest with Manage gets the same here.
 */
export function readGuestRuntimeActionAdmission(input: Readonly<{
  actionId: RuntimeActionIdV1;
  tracked: TrackedSession | null | undefined;
  custodianAccountId: string | null | undefined;
  readMachineEncryptionMode: () => MachineAdmission['encryptionMode'] | undefined;
}>): MachineAdmission | undefined {
  const { tracked, custodianAccountId } = input;
  const family = resolveRuntimeActionExecutionFamily(input.actionId);
  if (!tracked?.scopedSessionRequester || !custodianAccountId || !runsWithoutRequesterSignIn(tracked, custodianAccountId)
    || (family !== 'browser' && family !== 'computer')) return undefined;
  const encryptionMode = input.readMachineEncryptionMode();
  const { accountId, machineId, installationId } = tracked.scopedSessionRequester.attribution;
  return encryptionMode && { actorAccountId: accountId, custodianAccountId, machineId, installationId, role: 'use', encryptionMode };
}
