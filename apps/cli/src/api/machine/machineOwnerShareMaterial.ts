import { MACHINE_OWNER_SHARE_REQUIRED, MACHINE_SHARE_SYNC_PENDING } from '@happier-dev/protocol/machines/machineAccessV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MachineOwnerShareMaterialV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';

import { readCliAccountPredecessorHistory } from '@/api/client/accountKvJsonTransport';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';

/** One answer for a person the owner's record doesn't name, at the ingress and at the operation owner. */
export const MACHINE_OWNER_SHARE_UNLISTED_MESSAGE = 'The owner has to share this computer with you first.';

export function ownerShareRefusal(reason: 'pending' | 'unlisted' | 'role_changed') {
  const errorCode = reason === 'pending' ? MACHINE_SHARE_SYNC_PENDING : MACHINE_OWNER_SHARE_REQUIRED;
  const error = {
    pending: 'This computer is still receiving its share. Try again in a moment.',
    unlisted: MACHINE_OWNER_SHARE_UNLISTED_MESSAGE,
    role_changed: 'The owner has to share this computer again.',
  }[reason];
  const refusal = { ok: false as const, errorCode, error };
  return { ...refusal, admissionPredicate: 'machine_admission' as const,
    failureCause: projectActionFailureCauseV1(refusal, 'rpc.admission') };
}

/** The caller supplies the installed or authenticated Account, and admits the Machine's mode separately. */
export function readCliMachineOwnerShareMaterial(
  credentials: StoredCredentials | undefined, serverBaseUrl: string, signal?: AbortSignal,
): MachineOwnerShareMaterialV1 | undefined {
  if (!credentials || readAccountE2eeCustody(credentials) !== 'active') return undefined;
  const accountId = readAccountIdFromToken(credentials.token);
  const contentRoot = resolveCliAccountScopedCryptoMaterial(credentials, 'exclude')?.contentRoot;
  if (!accountId || !contentRoot) return undefined;
  return { accountId, contentRoot, readHistory: () => readCliAccountPredecessorHistory({ credentials, serverBaseUrl, signal }) };
}
