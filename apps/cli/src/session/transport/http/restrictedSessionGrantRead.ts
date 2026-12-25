import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { machineSecretGrantSubjectKey, type MachineSessionSecretGrantSubjectV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { computeSessionSecretGrantRequestDigestV1, openMachineSessionSecretGrantV1, SessionSecretGrantResultV1Schema,
  type MachineSessionSecretGrantContentV1, type SessionSecretGrantWithheldV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import type { SessionDataKeyCipher } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';

import axios from '@/api/client/credentialAxios';

/**
 * Reads the new Session's own grants with the installed Action and its installation proof.
 * Returns each asked-for credential's opened content keyed by its subject, or `null` when any is missing or unreadable.
 * A Team credential Home withholds ends the read with the Team owner's reason: it will not come back for this birth.
 */
export async function readInstalledRestrictedSessionGrants(input: Readonly<{
  sessionId: string;
  serverUrl: string;
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'serverIdentityId' | 'accountId' | 'custodianAccountId' | 'machineId' | 'installationId'>;
  installationPrivateKey: string;
  installationXWingSeed: Uint8Array;
  credentials: readonly MachineSessionSecretGrantSubjectV1['credential'][];
  /** The key this Session's messages use, asked for once its grants are there. `null` for a plain Session, `undefined` when it can't be opened. */
  readSessionCipher(): Promise<SessionDataKeyCipher | null | undefined>;
  authorizeRequest(request: Readonly<{ method: string; path: string; body: unknown }>):
    Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  signal?: AbortSignal;
}>): Promise<ReadonlyMap<string, MachineSessionSecretGrantContentV1> | Readonly<{ withheld: SessionSecretGrantWithheldV1['reason'] }>
  | Readonly<{ projectMissing: true }> | null> {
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
  const subjectKey = (credential: MachineSessionSecretGrantSubjectV1['credential']) =>
    machineSecretGrantSubjectKey({ v: 1, kind: 'session', ...body, credential });
  const asked = new Set(input.credentials.map(subjectKey));
  const withheld = result.data.withheld?.find(entry => asked.has(machineSecretGrantSubjectKey(entry.subject)));
  if (withheld) return Object.freeze({ withheld: withheld.reason });
  const grants = new Map<string, (typeof result.data.grants)[number][]>();
  for (const grant of result.data.grants) {
    const key = subjectKey(grant.credential);
    const matches = grants.get(key);
    if (matches) matches.push(grant);
    else grants.set(key, [grant]);
  }
  const issuer = { homeId: input.binding.serverIdentityId, accountId: input.binding.accountId };
  const opened = new Map<string, MachineSessionSecretGrantContentV1>();
  if (asked.size === 0) return opened;
  const missing = input.credentials.filter(credential => grants.get(subjectKey(credential))?.length !== 1);
  // The person's device can bring their Project again, so the caller learns when it is all that is missing.
  if (missing.length > 0) return missing.every(({ kind }) => kind === 'startProject') ? { projectMissing: true } : null;
  const sessionCipher = await input.readSessionCipher();
  if (sessionCipher === undefined) return null;
  for (const credential of input.credentials) {
    const key = subjectKey(credential);
    if (opened.has(key)) continue;
    const content = await openMachineSessionSecretGrantV1({ ...body, issuer, grant: grants.get(key)![0]!,
      installationXWingSeed: input.installationXWingSeed, sessionCipher });
    input.signal?.throwIfAborted();
    if (content?.kind !== credential.kind) return null;
    opened.set(key, content);
  }
  return opened;
}
