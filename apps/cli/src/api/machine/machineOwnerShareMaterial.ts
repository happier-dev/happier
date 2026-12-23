import type { MachineOwnerShareMaterialV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';

import { readCliAccountPredecessorHistory } from '@/api/client/accountKvJsonTransport';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';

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
