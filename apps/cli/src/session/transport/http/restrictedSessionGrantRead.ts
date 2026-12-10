import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeSessionSecretGrantRequestDigestV1, openMachineSessionSecretGrantV1,
  SessionSecretGrantResultV1Schema } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import type { readRestrictedSpawnSavedSecretSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import axios from '@/api/client/credentialAxios';

/** Reads the new Session's own selected grants with the installed Action and its installation proof. */
export async function readInstalledRestrictedSessionGrants(input: Readonly<{
  sessionId: string;
  serverUrl: string;
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'serverIdentityId' | 'accountId' | 'custodianAccountId' | 'machineId' | 'installationId'>;
  installationPrivateKey: string;
  installationXWingSeed: Uint8Array;
  selection: NonNullable<ReturnType<typeof readRestrictedSpawnSavedSecretSelectionV1>>;
  authorizeRequest(request: Readonly<{ method: string; path: string; body: unknown }>):
    Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  signal?: AbortSignal;
}>): Promise<Readonly<Record<string, string>> | null> {
  input.signal?.throwIfAborted();
  const { machineId, installationId, custodianAccountId } = input.binding;
  const body = { operation: 'read', sessionId: input.sessionId, machineId, installationId } as const;
  const request = { ...body, proof: signMachineInstallationProof({ privateKey: input.installationPrivateKey,
    payload: { version: 1, accountId: custodianAccountId, machineId, installationId,
      sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } } }) };
  const path = `/v1/sessions/${encodeURIComponent(input.sessionId)}/machine-secret-grants`;
  const headers = await input.authorizeRequest({ method: 'POST', path, body: request });
  if (!headers) return null;
  const response = await axios.post<unknown>(`${input.serverUrl}${path}`, request, { headers,
    signal: input.signal, maxRedirects: 0, validateStatus: () => true });
  input.signal?.throwIfAborted();
  if (response.status !== 200) return null;
  const result = SessionSecretGrantResultV1Schema.safeParse(response.data);
  if (!result.success || !result.data.ok) return null;
  const grants = result.data.grants;
  const issuer = { homeId: input.binding.serverIdentityId, accountId: input.binding.accountId };
  const environment: Array<[string, string]> = [];
  for (const { name, resourceId, revision } of input.selection) {
    const matches = grants.filter(grant => grant.credential.kind === 'savedSecret'
      && grant.credential.resourceId === resourceId && grant.credential.resourceRevision === revision);
    if (matches.length !== 1) return null;
    const opened = await openMachineSessionSecretGrantV1({ ...body, issuer, grant: matches[0]!,
      installationXWingSeed: input.installationXWingSeed });
    input.signal?.throwIfAborted();
    if (opened?.kind !== 'savedSecret') return null;
    environment.push([name, opened.value]);
  }
  return Object.freeze(Object.fromEntries(environment));
}
