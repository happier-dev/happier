import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { machineSecretGrantSubjectKey, type MachineSessionSecretGrantSubjectV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { verifyScopedWorkProofsV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeSessionSecretGrantRequestDigestV1, sessionConnectedAccountPickProofRequestV1, openMachineSessionSecretGrantV1, SessionSecretGrantResultV1Schema,
  type OpenedMachineSessionSecretGrantContentV1, type SessionSecretGrantResultV1, type SessionSecretGrantWithheldV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import type { ProjectAccountWorkspaceRefKeyV1 } from '@happier-dev/protocol/projects/workspaceRefKeyV1';
import type { SessionDataKeyCipher } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import axios from '@/api/client/credentialAxios';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { rethrowUnavailableRestrictedHomeRead } from '@/daemon/sessionEncryption/requesterCurrentness';

export type RestrictedSessionGrantRefusal = Readonly<{
  refusal: Extract<SessionSecretGrantResultV1, { ok: false }> | Readonly<{ error: 'credential_scope_denied' }>;
}>;

export const projectSessionGrantAuthenticationFailed = { code: 'project_session_grant_authentication_failed',
  message: "This computer couldn't verify the Project grant. Open the Session in the App to bring it again." } as const;

export type OpenedRestrictedSessionGrant = OpenedMachineSessionSecretGrantContentV1
  & Readonly<{ projectWorkspaceRef?: ProjectAccountWorkspaceRefKeyV1;
    connectedAccount?: Extract<MachineSessionSecretGrantSubjectV1['credential'], { kind: 'connectedService' }> }>;

export type ProjectSessionGrantAuthenticationFailure = Readonly<{
  projectAuthenticationFailure: typeof projectSessionGrantAuthenticationFailed;
}>;

type InstalledRestrictedSessionGrantReader = Readonly<{
  sessionId: string;
  serverUrl: string;
  binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'serverIdentityId' | 'accountId' | 'custodianAccountId' | 'machineId' | 'installationId'>;
  installationPrivateKey: string;
  authorizeRequest(request: Readonly<{ method: string; path: string; body: unknown }>):
    Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  signal?: AbortSignal;
  onHttpRefusal?: (status: number, grantRefusal?: string) => void;
}>;

async function readInstalledRestrictedSessionGrantEnvelopes(input: InstalledRestrictedSessionGrantReader, timeoutMs?: number): Promise<
  Extract<SessionSecretGrantResultV1, { ok: true }> | RestrictedSessionGrantRefusal | null
> {
  input.signal?.throwIfAborted();
  const { machineId, installationId, custodianAccountId } = input.binding;
  const body = { operation: 'read', sessionId: input.sessionId, machineId, installationId } as const;
  const request = { ...body, proof: signMachineInstallationProof({ privateKey: input.installationPrivateKey,
    payload: { version: 1, accountId: custodianAccountId, machineId, installationId,
      sessionSecretGrant: { requestBodyDigest: computeSessionSecretGrantRequestDigestV1(body) } } }, signCliMachineInstallationMessage) };
  const path = `/v1/sessions/${encodeURIComponent(input.sessionId)}/machine-secret-grants`;
  const headers = await input.authorizeRequest({ method: 'POST', path, body: request });
  if (!headers) return null;
  const response = await axios.post<unknown>(`${input.serverUrl}${path}`, request, { headers,
    signal: input.signal, maxRedirects: 0, validateStatus: () => true,
    ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}) }).catch(error => {
    input.signal?.throwIfAborted();
    rethrowUnavailableRestrictedHomeRead(error);
    throw error;
  });
  input.signal?.throwIfAborted();
  if (response.status !== 200) rethrowUnavailableRestrictedHomeRead(createHttpStatusError(response.status, 'Session grant read failed'));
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
  return result.data;
}

/**
 * Home's refusal for already lent Direct shares. No ciphertext needs to be opened for Send. Home names every share this Session
 * was lent, also one it left; `unnamed` ones were deleted by whoever shared them, or never lent to it.
 */
export async function readWithdrawnInstalledSessionGrants(
  input: InstalledRestrictedSessionGrantReader,
  resourceIds: ReadonlySet<string>,
  timeoutMs: number,
): Promise<Readonly<{ withdrawn: 'team' | 'personal' | null; unnamed: readonly string[] }> | null> {
  const result = await readInstalledRestrictedSessionGrantEnvelopes(input, timeoutMs);
  if (!result || 'refusal' in result) return null;
  const withdrawn = result.withheld?.find(({ subject, reason }) => subject.credential.kind === 'teamCredential'
    && resourceIds.has(subject.credential.resourceId) && reason === 'access_removed');
  const named = new Set([...result.grants, ...result.withheld?.map(({ subject }) => subject) ?? []]
    .flatMap(({ credential }) => credential.kind === 'teamCredential' ? [credential.resourceId] : []));
  return { withdrawn: withdrawn?.subject.credential.kind === 'teamCredential' ? withdrawn.subject.credential.teamId ? 'team' : 'personal' : null,
    unnamed: [...resourceIds].filter(id => !named.has(id)) };
}

/**
 * Reads the new Session's own grants with the installed Action and its installation proof.
 * Returns each asked-for credential's opened content keyed by its subject, the credentials that aren't there, or `null` when
 * any is unreadable. An unopened Project grant for this exact Session and installation has its own refusal.
 * A Team credential Home withholds ends the read with the Team owner's reason: it will not come back for this birth.
 */
export async function readInstalledRestrictedSessionGrants(input: InstalledRestrictedSessionGrantReader & Readonly<{
  binding: InstalledRestrictedSessionGrantReader['binding'] & Pick<ExternalActionExecutionAuthorizationBindingV1, 'accountEncryptionMode'>;
  installationXWingSeed: Uint8Array;
  rentalBroker?: Parameters<typeof openMachineSessionSecretGrantV1>[0]['rentalBroker'];
  credentials: readonly MachineSessionSecretGrantSubjectV1['credential'][];
  /** Those of them the Session goes on without: one that isn't there is left out of the answer. */
  optional?: readonly MachineSessionSecretGrantSubjectV1['credential'][];
  /** Services that may use a previously lent account. Never request an account from the Machine's inventory. */
  automaticConnectedServices?: readonly string[];
  keptConnectedAccountAuthority?: Readonly<{ key: string; original: readonly MachineSessionSecretGrantSubjectV1['credential'][] }>;
  /** A selection made after start belongs to ordinary Project use. */
  skipSelectedProject?: boolean;
  /** The key this Session's messages use, asked for once its grants are there, also when none is asked for: its person's App
   * publishes both. `null` for a plain Session, `undefined` when it can't be opened. */
  readSessionCipher(): Promise<SessionDataKeyCipher | null | undefined>;
}>): Promise<ReadonlyMap<string, OpenedRestrictedSessionGrant> | Readonly<{ withheld: SessionSecretGrantWithheldV1['reason'] }>
  | Readonly<{ missing: readonly MachineSessionSecretGrantSubjectV1['credential'][]; connectedAccountNotLent?: true }>
  | RestrictedSessionGrantRefusal | ProjectSessionGrantAuthenticationFailure | null> {
  const result = await readInstalledRestrictedSessionGrantEnvelopes(input);
  if (!result || 'refusal' in result) return result;
  const { machineId, installationId } = input.binding;
  const body = { sessionId: input.sessionId, machineId, installationId };
  const subjectKey = (credential: MachineSessionSecretGrantSubjectV1['credential']) =>
    machineSecretGrantSubjectKey({ v: 1, kind: 'session', ...body, credential });
  const asked = new Set(input.credentials.map(subjectKey));
  const withheld = result.withheld?.find(entry => asked.has(machineSecretGrantSubjectKey(entry.subject)));
  if (withheld) return Object.freeze({ withheld: withheld.reason });
  const opened = new Map<string, OpenedRestrictedSessionGrant>();
  // Match a Saved Secret by resource first, then apply the revision pinned at start.
  const indexedKey = (credential: MachineSessionSecretGrantSubjectV1['credential']) =>
    subjectKey(credential.kind === 'savedSecret' ? { ...credential, resourceRevision: 0 } : credential);
  const issuer = { homeId: input.binding.serverIdentityId, accountId: input.binding.accountId };
  const authority = input.keptConnectedAccountAuthority;
  const original = new Set(authority?.original.map(subjectKey));
  const key = authority && decodeBase64(authority.key);
  let accepted: typeof result.grants;
  try {
    accepted = result.grants.filter(grant => {
      if (grant.credential.kind !== 'connectedService') return true;
      if (grant.sessionId !== input.sessionId || grant.machineId !== machineId || grant.installationId !== installationId) return false;
      if (input.binding.accountEncryptionMode === 'plain') return grant.scopedWorkProofs === undefined;
      if (!grant.scopedWorkProofs) return !key || original.has(subjectKey(grant.credential));
      return !!key && verifyScopedWorkProofsV1({
        request: sessionConnectedAccountPickProofRequestV1(issuer.homeId, issuer.accountId, grant),
        proofs: grant.scopedWorkProofs, key,
      });
    });
  } finally { key?.fill(0); }
  const delivered = Map.groupBy(accepted, grant => indexedKey(grant.credential));
  const matches = new Map<string, (typeof result.grants)[number]>();
  const missing = [];
  for (const credential of input.credentials) {
    const candidates = delivered.get(indexedKey(credential))?.filter(({ credential: brought }) =>
      brought.kind !== 'savedSecret' || credential.kind !== 'savedSecret' || brought.resourceRevision >= credential.resourceRevision);
    if (candidates?.length === 1) matches.set(subjectKey(credential), candidates[0]!);
    else if (!input.optional?.includes(credential)) missing.push(credential);
  }
  if (missing.length > 0) {
    const connectedAccountNotLent = missing.some(credential => credential.kind === 'connectedService'
      && !result.grants.some(grant => subjectKey(grant.credential) === subjectKey(credential)));
    return { missing, ...(connectedAccountNotLent ? { connectedAccountNotLent: true } : {}) };
  }
  const sessionCipher = await input.readSessionCipher();
  if (sessionCipher === undefined) return null;
  const automatic = new Set(input.automaticConnectedServices);
  const automaticKeys = new Set<string>();
  for (const grant of accepted) {
    if (grant.credential.kind !== 'connectedService'
      || !automatic.has(buildQualifiedPluginContributionKey(grant.credential.service))) continue;
    const key = subjectKey(grant.credential);
    if (matches.has(key) || delivered.get(key)?.length !== 1) continue;
    matches.set(key, grant);
    automaticKeys.add(key);
  }
  for (const [key, grant] of matches) {
    if (input.skipSelectedProject && grant.credential.kind === 'startProject' && grant.credential.workspaceRef) continue;
    const content = await openMachineSessionSecretGrantV1({ ...body, issuer, grant,
      rentalBroker: input.rentalBroker, rentalCustodianAccountId: input.binding.custodianAccountId, installationXWingSeed: input.installationXWingSeed, sessionCipher });
    input.signal?.throwIfAborted();
    if (content?.kind !== grant.credential.kind) {
      // A Discussion key that doesn't open counts as none: the person invites the Session again.
      if (automaticKeys.has(key) || grant.credential.kind === 'discussion') continue;
      if (grant.credential.kind === 'startProject' && grant.sessionId === input.sessionId
        && grant.machineId === machineId && grant.installationId === installationId) {
        return { projectAuthenticationFailure: projectSessionGrantAuthenticationFailed };
      }
      return null;
    }
    opened.set(key, grant.credential.kind === 'startProject' && grant.credential.workspaceRef
      ? { ...content, projectWorkspaceRef: grant.credential.workspaceRef }
      : grant.credential.kind === 'connectedService' && automaticKeys.has(key)
        ? { ...content, connectedAccount: grant.credential } : content);
  }
  return opened;
}
