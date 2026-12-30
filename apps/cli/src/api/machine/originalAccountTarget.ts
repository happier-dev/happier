import type { ActionExecuteResult } from '@happier-dev/protocol';
import type { MachineAccessRefusalCode } from '@happier-dev/protocol/machines/machineAccessV1';
import type { StoredCredentials } from '@/persistence';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RECIPIENT_KEY_PENDING_MESSAGE } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import type { CurrentAccountMachineInventoryItem } from './resolveCurrentAccountMachineTarget';

/** Classify the already-read requester inventory before disclosing or dispatching an Action. */
export async function resolveOriginalAccountMachineTarget(input: Readonly<{
  machineId: string;
  machines: readonly CurrentAccountMachineInventoryItem[] | undefined;
  accountId: string | null;
  accountMode: 'plain' | 'e2ee';
  authenticationKind: string | undefined;
  credentialProvenance: StoredCredentials['credentialProvenance'];
  managedAdmission: boolean;
  isCurrent: () => Promise<boolean>;
}>): Promise<
  | Readonly<{ kind: 'ready'; machine: CurrentAccountMachineInventoryItem; foreign: boolean }>
  | Readonly<{ kind: 'refused'; execution: Extract<ActionExecuteResult, { ok: false }> }>
> {
  const refuse = (errorCode: MachineAccessRefusalCode | 'machine_inventory_unavailable' | 'target_unavailable'
    | 'requester_account_material_unavailable') => ({
    kind: 'refused' as const,
    execution: {
      ok: false as const,
      errorCode,
      // The code stays typed; the text says what the member can do about missing access or a key the Machine doesn't have yet.
      error: errorCode === 'recipient_key_pending' ? RECIPIENT_KEY_PENDING_MESSAGE
        : errorCode === 'access_denied' ? 'You don’t have access to this computer, or it no longer exists. Ask its owner to share it with you.'
          : errorCode,
      effectAttempted: false,
      failureCause: projectActionFailureCauseV1({ code: errorCode }, 'dispatch.machine_selection', { allowUnknownErrorCode: true }),
    },
  });
  if (!input.machines) return refuse('machine_inventory_unavailable');
  const machine = input.machines.find(row => row.id === input.machineId);
  // Home deliberately gives hidden and missing rows the same exact-read result.
  if (!machine || !machine.access) return refuse('access_denied');
  if (machine.kind !== 'persistent' || machine.revokedAt !== null || machine.replacedByMachineId !== null) {
    return refuse('machine_unavailable');
  }
  if (machine.access.accessState !== 'ready') {
    return refuse(machine.access.reason ?? (machine.access.accessState === 'key_pending'
      ? 'recipient_key_pending' : 'machine_unavailable'));
  }
  if (!await input.isCurrent()) return refuse('target_unavailable');
  const foreign = machine.access.custodian.accountId !== input.accountId;
  if (!foreign && machine.access.resourceMode !== input.accountMode) return refuse('encryption_material_unavailable');
  if (foreign && ((input.authenticationKind !== 'account' && input.authenticationKind !== 'terminal')
    || input.credentialProvenance === 'api_token') && !input.managedAdmission) return refuse('requester_account_material_unavailable');
  // Home waits for RPC registration when dispatching to this Machine.
  return { kind: 'ready', machine, foreign };
}
