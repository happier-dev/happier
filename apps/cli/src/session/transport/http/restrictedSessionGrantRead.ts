import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { machineSecretGrantSubjectKey, type MachineSessionSecretGrantSubjectV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { computeSessionSecretGrantRequestDigestV1, openMachineSessionSecretGrantV1, SessionSecretGrantResultV1Schema,
  type MachineSessionSecretGrantContentV1, type SessionSecretGrantResultV1, type SessionSecretGrantWithheldV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import type { SessionDataKeyCipher } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';

import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import axios from '@/api/client/credentialAxios';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE } from '@/daemon/sessionEncryption/requesterCurrentness';

function rethrowUnavailableGrantRead(error: unknown): void {
  const failure = classifyServerEndpointError(error);
  if (failure.retryable && failure.kind !== 'generation_conflict') {
    throw new PluginError({ code: 'server_unreachable', retryable: true, message: REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE }, { cause: error });
  }
}

export type RestrictedSessionGrantRefusal = Readonly<{
  refusal: Extract<SessionSecretGrantResultV1, { ok: false }> | Readonly<{ error: 'credential_scope_denied' }>;
}>;

/**
 * Reads the new Session's own grants with the installed Action and its installation proof.
 * Returns each asked-for credential's opened content keyed by its subject, the credentials that aren't there, or `null` when
 * any is unreadable.
 * A Team credential Home withholds ends the read with the Team owner's reason: it will not come back for this birth.
 */
export async function readInstalledRestrictedSessionGrants(input: Readonly<{
  sessionId: string;
  serverUrl: string;
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'serverIdentityId' | 'accountId' | 'custodianAccountId' | 'machineId' | 'installationId'>;
  installationPrivateKey: string;
  installationXWingSeed: Uint8Array;
  credentials: readonly MachineSessionSecretGrantSubjectV1['credential'][];
  /** Those of them the Session goes on without: one that isn't there is left out of the answer. */
  optional?: readonly MachineSessionSecretGrantSubjectV1['credential'][];
  /** The key this Session's messages use, asked for once its grants are there, also when none is asked for: its person's App
   * publishes both. `null` for a plain Session, `undefined` when it can't be opened. */
  readSessionCipher(): Promise<SessionDataKeyCipher | null | undefined>;
  authorizeRequest(request: Readonly<{ method: string; path: string; body: unknown }>):
    Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  signal?: AbortSignal;
  onHttpRefusal?: (status: number, grantRefusal?: string) => void;
}>): Promise<ReadonlyMap<string, MachineSessionSecretGrantContentV1> | Readonly<{ withheld: SessionSecretGrantWithheldV1['reason'] }>
  | Readonly<{ missing: readonly MachineSessionSecretGrantSubjectV1['credential'][] }> | RestrictedSessionGrantRefusal | null> {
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
    signal: input.signal, maxRedirects: 0, validateStatus: () => true }).catch(error => {
    input.signal?.throwIfAborted();
    rethrowUnavailableGrantRead(error);
    throw error;
  });
  input.signal?.throwIfAborted();
  if (response.status !== 200) rethrowUnavailableGrantRead(createHttpStatusError(response.status, 'Session grant read failed'));
  const result = SessionSecretGrantResultV1Schema.safeParse(response.data);
  if (result.success && !result.data.ok) {
    input.onHttpRefusal?.(response.status, result.data.error);
    const status = result.data.error === 'grant_invalid' ? 400 : result.data.error === 'machine_unavailable' ? 403 : 404;
    return response.status === status ? { refusal: result.data } : null;
  }
  if (response.status === 403 && response.data && typeof response.data === 'object'
    && Reflect.get(response.data, 'error') === 'credential_scope_denied') {
    input.onHttpRefusal?.(response.status, 'credential_scope_denied');
    return { refusal: { error: 'credential_scope_denied' } };
  }
  if (response.status !== 200 || !result.success || !result.data.ok) {
    input.onHttpRefusal?.(response.status);
    return null;
  }
  const subjectKey = (credential: MachineSessionSecretGrantSubjectV1['credential']) =>
    machineSecretGrantSubjectKey({ v: 1, kind: 'session', ...body, credential });
  const asked = new Set(input.credentials.map(subjectKey));
  const withheld = result.data.withheld?.find(entry => asked.has(machineSecretGrantSubjectKey(entry.subject)));
  if (withheld) return Object.freeze({ withheld: withheld.reason });
  const opened = new Map<string, MachineSessionSecretGrantContentV1>();
  // Match a Saved Secret by resource first, then apply the revision pinned at start.
  const indexedKey = (credential: MachineSessionSecretGrantSubjectV1['credential']) =>
    subjectKey(credential.kind === 'savedSecret' ? { ...credential, resourceRevision: 0 } : credential);
  const delivered = Map.groupBy(result.data.grants, grant => indexedKey(grant.credential));
  const matches = new Map<string, (typeof result.data.grants)[number]>();
  const missing = [];
  for (const credential of input.credentials) {
    const candidates = delivered.get(indexedKey(credential))?.filter(({ credential: brought }) =>
      brought.kind !== 'savedSecret' || credential.kind !== 'savedSecret' || brought.resourceRevision >= credential.resourceRevision);
    if (candidates?.length === 1) matches.set(subjectKey(credential), candidates[0]!);
    else if (!input.optional?.includes(credential)) missing.push(credential);
  }
  if (missing.length > 0) return { missing };
  const sessionCipher = await input.readSessionCipher();
  if (sessionCipher === undefined) return null;
  const issuer = { homeId: input.binding.serverIdentityId, accountId: input.binding.accountId };
  for (const [key, grant] of matches) {
    const content = await openMachineSessionSecretGrantV1({ ...body, issuer, grant,
      installationXWingSeed: input.installationXWingSeed, sessionCipher });
    input.signal?.throwIfAborted();
    if (content?.kind !== grant.credential.kind) return null;
    opened.set(key, content);
  }
  return opened;
}
