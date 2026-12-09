import { readAuthTokenProvenance, RestrictedMachineCredentialScopeV1Schema } from '@happier-dev/protocol/auth/authToken';

import { decodeJwtPayload, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';

/** A routing hint only. The Home verifies the bearer and its installed binding. */
export function readRestrictedMachineCredentialScope(token: string) {
  const claims = decodeJwtPayload(token);
  if (readAuthTokenProvenance(claims, { allowLegacyHome: false })?.provenance.kind !== 'restricted_machine') {
    return undefined;
  }
  const extras = claims?.extras;
  const rawScope = claims?.restrictedMachine
    ?? (extras && typeof extras === 'object' && 'restrictedMachine' in extras ? extras.restrictedMachine : undefined);
  const scope = RestrictedMachineCredentialScopeV1Schema.safeParse(rawScope);
  if (!scope.success || !readAccountSignInIdFromToken(token) || scope.data.machineId === '.' || scope.data.machineId === '..') {
    return null;
  }
  return scope.data;
}
