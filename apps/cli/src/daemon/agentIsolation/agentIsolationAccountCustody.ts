import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readPublishedMachineRow, readPublishedMachineRowWithLegacyOwnerProof } from '@/api/machine/readPublishedMachineRow';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { hasStoredSessionCredentialProvenance, isMachineCliSignIn, sameStoredCredentials, type StoredCredentials } from '@/persistence';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { selectHostRequesterExecutionIdentity, type HostRequesterExecutionIdentity,
  type HostRequesterExecutionIdentityInput } from './agentIsolationLaunchPolicy';

type SessionOwnershipProjection = Readonly<Pick<RawSessionRecord, 'id' | 'ownerAccountId' | 'effectiveAccess' | 'share' | 'metadataLayoutVersion'>>;
/** The exact bearer read captured by this invocation's Session admission. */
export type AdmittedSessionOwnerRead = Readonly<{
  token: string;
  serverHttpBaseUrl: string;
  session: SessionOwnershipProjection;
}>;

/** The HTTP producer and already-admitted receiver qualify the same exact raw
 * Session. Captured rows never mint Account/Machine custody or private birth.
 * Home answers a Restricted sign-in with every Session placed on its Machine, seen as that Session's owner sees it,
 * so the 'owner' role alone never makes it this Account's. */
export function selectHostAccountExecutionIdentityForSession(input: Readonly<{
  kind: 'agent' | 'automation';
  /** The sign-in that read the Session. */
  token: string;
  hostAccount: NonNullable<HostRequesterExecutionIdentityInput['hostAccountAgent']>;
  hostHomeServerIdentityId: string | null | undefined;
  sessionId: string;
  session: SessionOwnershipProjection | null;
}>): HostRequesterExecutionIdentity {
  const ownerAccountId = input.session?.ownerAccountId;
  if (!input.sessionId || !input.session || input.session.id !== input.sessionId
    || readSessionAccessProjectionRoleV1(input.session) !== 'owner'
    || (ownerAccountId === undefined ? readRestrictedMachineCredentialScope(input.token) !== undefined
      : ownerAccountId !== input.hostAccount.accountId)) {
    return { kind: 'unknown', reason: 'session_requester_unavailable' };
  }
  return selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: input.hostHomeServerIdentityId,
    ...(input.kind === 'automation' ? { hostAccountAutomation: input.hostAccount } : { hostAccountAgent: input.hostAccount }) });
}

/** Shared authenticated Account/Machine facts. This neither establishes Session
 * birth nor grants person presence; the Session custody owner proves its source. */
export async function readHostAccountExecutionIdentity(input: Readonly<{
  credentials: StoredCredentials | null | undefined;
  catalogCredentials: StoredCredentials | null | undefined;
  kind: 'agent' | 'automation';
  machineId: string | null | undefined;
  hostHomeServerIdentityId: string | null | undefined;
  serverHttpBaseUrl: string | null | undefined;
  /** Ordinary Session custody additionally proves this exact Session belongs
   * to the captured Account. Machine-only composition omits this fact. */
  exactSession?: Readonly<{ sessionId: string; serverId: string; happyHomeDir: string;
    admittedOwnerRead?: AdmittedSessionOwnerRead }>;
  isCurrent(): boolean | Promise<boolean>;
  captureAutomationGrant?: (grant: ApiTokenGrantV1) => void;
  signal?: AbortSignal;
}>): Promise<HostRequesterExecutionIdentity> {
  const unavailable = (): HostRequesterExecutionIdentity => ({ kind: 'unknown', reason: 'requester_authority_unavailable' });
  input.signal?.throwIfAborted();
  try {
    const credentials = input.credentials;
    if (!credentials || 'requesterSessionCredentialScope' in credentials
      || input.catalogCredentials !== undefined && !sameStoredCredentials(credentials, input.catalogCredentials)
      || !(input.kind === 'automation' ? credentials.credentialProvenance === 'api_token'
        : hasStoredSessionCredentialProvenance(credentials))
      || !input.hostHomeServerIdentityId || !input.machineId || !input.serverHttpBaseUrl || !await input.isCurrent()) return unavailable();
    const installation = readInstallationIdentityIfExistsSync();
    if (!installation) return unavailable();
    const accountId = input.kind === 'automation' ? await (async () => {
      // Only API-token automations need the SDK; loaded here so runners importing this
      // custody owner do not load the SDK client stack (and its Undici transport).
      const { connect } = await import('@happier-dev/sdk');
      const client = connect({ endpoint: input.serverHttpBaseUrl!, token: credentials.token });
      try {
        const principal = await client.apiTokens.self({ signal: input.signal });
        input.captureAutomationGrant?.(principal.grant);
        return principal.accountId;
      }
      finally { await client.close(); }
    })() : readAccountIdFromToken(credentials.token);
    if (!accountId || !await input.isCurrent()) return unavailable();
    const exactSession = input.exactSession;
    const serverHttpBaseUrl = input.serverHttpBaseUrl;
    const machineId = input.machineId;
    const homeServerIdentityId = input.hostHomeServerIdentityId;
    const checkLocalCustody = async (target: NonNullable<typeof exactSession>): Promise<boolean> => {
      if (!target.sessionId || !target.serverId || !target.happyHomeDir) return false;
      const { readRequesterSessionExecutionCustodyForHost } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
      return await readRequesterSessionExecutionCustodyForHost({ ...target,
        attribution: { serverId: target.serverId, accountId, machineId, installationId: installation.installationId },
        credentials, homeServerIdentityId }) !== 'unavailable';
    };
    const readExactSession = async (target: NonNullable<typeof exactSession>) => {
      const admitted = target.admittedOwnerRead;
      if (admitted && admitted.token === credentials.token
        && normalizeServerHttpBaseUrl(admitted.serverHttpBaseUrl) === normalizeServerHttpBaseUrl(serverHttpBaseUrl)
        && admitted.session.id === target.sessionId) {
        return { session: admitted.session };
      }
      try {
        const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
        const session = await fetchSessionById({ token: credentials.token, sessionId: target.sessionId,
          serverUrl: serverHttpBaseUrl, reason: 'requester-binding', signal: input.signal });
        return { session };
      } catch (error) {
        return { error };
      }
    };

    // An ordinary stored sign-in can start both authenticated reads after local
    // custody agrees. Restricted and legacy sign-ins still qualify Machine first.
    const parallel = exactSession && input.kind === 'agent' && isMachineCliSignIn(credentials);
    if (parallel && !await checkLocalCustody(exactSession)) return unavailable();
    input.signal?.throwIfAborted();
    const machine = runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => input.kind === 'automation'
      ? { row: await readPublishedMachineRow(machineId, credentials, { signal: input.signal }), legacyOwnerOnly: false }
      : readPublishedMachineRowWithLegacyOwnerProof(machineId, credentials, { signal: input.signal }));
    const openingSession = parallel ? readExactSession(exactSession) : undefined;
    const observation = await machine;
    const row = observation?.row;
    const legacyOwnerOnly = input.kind === 'agent' && observation?.legacyOwnerOnly === true;
    input.signal?.throwIfAborted();
    if (!row || !await input.isCurrent() || readInstallationIdentityIfExistsSync()?.installationId !== installation.installationId
      || row.id !== machineId || row.installationId !== installation.installationId
      || row.revokedAt != null || row.replacedByMachineId != null
      || !legacyOwnerOnly && row.access?.accessState !== 'ready') return unavailable();
    const custodianAccountId = legacyOwnerOnly ? accountId : row.access?.custodian.accountId;
    if (!custodianAccountId) return unavailable();
    const custody = { accountId, machineId: row.id, installationId: installation.installationId, custodianAccountId };
    if (exactSession) {
      if (!parallel && !await checkLocalCustody(exactSession)) return unavailable();
      const sessionRead = await (openingSession ?? readExactSession(exactSession));
      let session: SessionOwnershipProjection | null = null;
      if ('error' in sessionRead) {
        // A temporary Home read failure does not establish Session custody.
        const { rethrowRequesterHomeReadFailure } = await import('@/daemon/sessionEncryption/requesterCurrentness');
        rethrowRequesterHomeReadFailure(sessionRead.error);
      } else {
        session = sessionRead.session;
      }
      input.signal?.throwIfAborted();
      if (!await input.isCurrent() || readInstallationIdentityIfExistsSync()?.installationId !== installation.installationId) return unavailable();
      return selectHostAccountExecutionIdentityForSession({ kind: input.kind, token: credentials.token, hostAccount: custody,
        hostHomeServerIdentityId: homeServerIdentityId, sessionId: exactSession.sessionId, session });
    }
    return selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: input.hostHomeServerIdentityId,
      ...(input.kind === 'automation' ? { hostAccountAutomation: custody } : { hostAccountAgent: custody }) });
  } catch (error) {
    input.signal?.throwIfAborted();
    const { projectRequesterHomeReadFailure } = await import('@/daemon/sessionEncryption/requesterCurrentness');
    const failure = projectRequesterHomeReadFailure(error);
    if (isPluginError(failure) && failure.code === 'project_requester_home_unavailable') throw failure;
    return unavailable();
  }
}
