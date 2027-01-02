import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { resolveSessionAutoResumeAdmissionV1, SESSION_EXPLICIT_STOP_METADATA_KEY } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { openInstallationSealedDataKey } from '@/api/machine/openMachineInstallationDataKey';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE } from '@/daemon/sessionEncryption/requesterCurrentness';
import { buildExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { opensWaitingSessionMessage } from '@/session/transport/encryption/openWaitingSessionMessage';
import { resolveSessionTransportContextFromMaterial, type SessionTransportEncryptionMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchRestrictedSessionAttachDetail, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';

import { readKeptScopedSession, type StoppedScopedSession } from '../sessionRegistry';
import { buildScopedMoveRecap, SessionMoveRecapUnavailableError } from '../sessions/moveRecap';
import type { readRestrictedSessionHttpAuthority } from './commitRestrictedDaemonSessionBirth';
import type { StartProjectV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { resolveSessionProjectKeyV1, type SessionProjectKeyResolutionV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { readScopedSessionHomeAuthority } from './scopedSessionHomeCalls';
import type { ScopedSessionRequester } from './scopedSessionLaunch';

type RestrictedDaemonSessionRead = Readonly<{
  sessionId: string;
  binding: ExternalActionExecutionAuthorizationBindingV1;
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>;
  token: string;
  /** Which key the person's sealed start brought. An encrypted Session under any other key does not open. */
  sessionKeyDigest: string | undefined;
  signal?: AbortSignal;
  reportHomeReadFailure?: true;
  /** A caller that already opened this installation's registration may reuse it. */
  confirmedInstallation?: NonNullable<Awaited<ReturnType<typeof readConfirmedRestrictedMachineInstallation>>>;
  onRefusal?: (stage: string, httpStatus?: number) => void;
}>;

type OpenedRestrictedSession = Readonly<{
  rawSession: RawSessionRecord;
  material: SessionTransportEncryptionMaterial;
}>;

/**
 * Reads the Session another person's signed Start created on this Machine, with the key their device
 * sealed to this installation. The Machine owner's Account keys never take part. The caller clears the key.
 */
export async function openRestrictedDaemonSession(input: RestrictedDaemonSessionRead): Promise<OpenedRestrictedSession | null> {
  const { sessionId, binding, authority, token, signal } = input;
  const { machineId, installationId, serverIdentityId: homeId } = binding;
  const path = `/v2/sessions/${encodeURIComponent(sessionId)}`;
  const recipientPromise = binding.accountEncryptionMode === 'e2ee'
    ? (input.confirmedInstallation ? Promise.resolve(input.confirmedInstallation) : readConfirmedRestrictedMachineInstallation({
        scope: { v: 1, homeId, machineId, installationId }, token, serverId: authority.projection.serverId,
      })).then(
        value => ({ ok: true as const, value }),
        error => ({ ok: false as const, error }),
      )
    : null;
  const headers = await authority.authorizeRequest({ method: 'GET', path }, signal).catch(() => {
    signal?.throwIfAborted();
    return null;
  });
  const refuse = (stage: string, httpStatus?: number) => {
    input.onRefusal?.(stage, httpStatus);
    return null;
  };
  if (!headers) return refuse('attach.authorize');
  let httpStatus: number | undefined;
  const detail = await runWithServerHttpBaseUrl(authority.projection.serverHttpBaseUrl, () =>
    fetchRestrictedSessionAttachDetail({ token, sessionId, reason: 'manual-recovery', signal,
      resolveAuthorizationHeaders: request => request.method === 'GET' && request.path === path ? headers : null,
      onHttpRefusal: status => { httpStatus = status; } })).catch(error => {
    signal?.throwIfAborted();
    httpStatus ??= readHttpStatus(error) ?? undefined;
    if (input.reportHomeReadFailure && classifyServerEndpointError(error).retryable) {
      throw new PluginError({ code: 'server_unreachable', retryable: true, message: REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE }, { cause: error });
    }
    return null;
  });
  if (!detail) return refuse('attach.detail', httpStatus);
  if (!detail.runtimeAdmitted || detail.session.id !== sessionId || detail.session.encryptionMode !== binding.accountEncryptionMode) {
    return refuse('attach.admission');
  }
  const rawSession = detail.session;
  try {
    if (binding.accountEncryptionMode === 'plain' && detail.machineEnvelope === null) {
      return { rawSession, material: { mode: 'plain' } };
    }
    if (binding.accountEncryptionMode !== 'e2ee' || !detail.machineEnvelope) return refuse('attach.envelope');
    const recipientResult = recipientPromise ? await recipientPromise : null;
    if (recipientResult && !recipientResult.ok) throw recipientResult.error;
    const recipient = recipientResult?.value ?? null;
    if (!recipient || recipient.accountId !== binding.custodianAccountId) return refuse('attach.installation');
    const key = await openInstallationSealedDataKey({ envelope: detail.machineEnvelope, scope: { purpose: 'session', sessionId },
      homeServerIdentityId: homeId, machineId, ...recipient });
    // Anyone can seal a key to this installation, so the Home's answer alone doesn't say whose key it is.
    if (key && digestScopedSessionKey(sessionId, key) !== input.sessionKeyDigest) {
      key.fill(0);
      return refuse('attach.session_key');
    }
    return key ? { rawSession, material: { mode: 'e2ee', dataEncryptionKey: key } } : refuse('attach.envelope');
  } catch {
    signal?.throwIfAborted();
    return refuse('attach.envelope');
  }
}

/** Opens a scoped Session this Machine runs, or can run again, with that Session's own kept start. The caller clears the key. */
export async function openKeptScopedSession(kept: StoppedScopedSession,
  home: Parameters<typeof readScopedSessionHomeAuthority>[0], signal?: AbortSignal): Promise<Readonly<{
  authority: RestrictedDaemonSessionRead['authority'];
  opened: OpenedRestrictedSession | null;
}> | null> {
  const { sessionId, scopedSessionRequester: requester } = kept;
  const signed = await readScopedSessionHomeAuthority(home, requester);
  if (!signed) return null;
  const { authorization: { binding }, authority } = signed;
  return { authority, opened: await openRestrictedDaemonSession({ sessionId, binding, authority, token: home.token,
    sessionKeyDigest: requester.sessionKeyDigest, signal }) };
}

/** Opens this person's own retained Session using its scoped Start, in either Account mode. */
export async function openOwnScopedSessionHere(input: Readonly<{
  sessionId: string;
  person: Pick<ScopedSessionRequester, 'attribution' | 'homeServerIdentityId'>;
  home: Parameters<typeof readScopedSessionHomeAuthority>[0];
  signal?: AbortSignal;
}>): Promise<Readonly<{ kept: StoppedScopedSession; opened: OpenedRestrictedSession }> | undefined> {
  const { sessionId, person, home, signal } = input;
  const kept = await readKeptScopedSession(sessionId);
  const runsFor = kept?.scopedSessionRequester;
  if (!kept || !runsFor || runsFor.homeServerIdentityId !== person.homeServerIdentityId
    || runsFor.attribution.accountId !== person.attribution.accountId || runsFor.attribution.machineId !== person.attribution.machineId
    || runsFor.attribution.installationId !== person.attribution.installationId) return undefined;
  const opened = (await openKeptScopedSession(kept, home, signal))?.opened;
  return opened ? { kept, opened } : undefined;
}

export type OwnSessionHere = Readonly<{
  material: SessionTransportEncryptionMaterial;
  stoppedByPerson: boolean;
  directory: string;
  directoryKind?: 'path' | 'managed';
  readProjectWorkspace: () => Promise<Readonly<{
    resolution: SessionProjectKeyResolutionV1<StartProjectV1['rows']['workspaceRefs'][number]>;
    rows: StartProjectV1['rows'];
  }>>;
}>;

/**
 * Open the retained placement and transport material for a Session that runs here for this requester.
 * It opens as that Session's own start here opens it. Undefined for everybody else's Session, and for one that isn't here.
 * The person's Stop stands in what doesn't open here, so the Machine's own mark says it.
 */
export async function openOwnSessionHere(input: Parameters<typeof openOwnScopedSessionHere>[0]
  & Readonly<{ accountEncryptionMode?: 'plain' | 'e2ee' }>): Promise<OwnSessionHere | undefined> {
  const { sessionId, home, signal } = input;
  const own = await openOwnScopedSessionHere(input);
  if (!own) return undefined;
  const { kept, opened: { material } } = own;
  if (material.mode !== (input.accountEncryptionMode ?? 'e2ee')) {
    if (material.mode === 'e2ee') material.dataEncryptionKey.fill(0);
    return undefined;
  }
  const runsFor = kept.scopedSessionRequester;
  return { material, stoppedByPerson: kept.personStoppedAt !== undefined,
    directory: kept.respawn.directory, directoryKind: kept.respawn.directoryKind, readProjectWorkspace: async () => {
    const { directory, directoryKind } = kept.respawn;
    const { readScopedSessionStartProject } = await import('./readScopedSessionStartProject');
    const { startProjectMissing } = await import('./readRestrictedDaemonSessionEnvironment');
    const scoped = await readScopedSessionStartProject(home, sessionId, runsFor, signal).catch(error => {
      if (!runsFor.startValues?.project && error instanceof Error && 'code' in error && error.code === startProjectMissing.code) return null;
      throw error;
    });
    const selected = scoped?.projectWorkspaceRef;
    const placement = selected ? { workspaceId: selected.id } : {
      path: directory, machineId: runsFor.attribution.machineId,
      ...(directoryKind === 'managed' ? { sessionDirectoryV1: { v: 1, kind: 'managed' } } : {}),
    };
    const rows = scoped?.project.rows ?? { workspaceRefs: [] };
    return { rows, resolution: resolveSessionProjectKeyV1(placement, selected?.serverId ?? runsFor.homeServerIdentityId, rows.workspaceRefs) };
  } };
}

/** With `waitingMessageId` an encrypted Session attaches only when that message, or the person's Resume without one, opens with its key. */
export async function resolveRestrictedDaemonSessionAttach(input: RestrictedDaemonSessionRead & Readonly<{ waitingMessageId?: string; requestedAt?: number; localPersonStopAt?: number;
  readWaitingPersonModel?: boolean;
  /** The Agent goes on from this Session's messages: it has no conversation of its own here yet. */
  goesOnFromRecap?: Pick<Parameters<typeof buildScopedMoveRecap>[0], 'directory' | 'recap'>;
}>) {
  const opened = await openRestrictedDaemonSession(input);
  if (!opened) return null;
  const { rawSession, material } = opened;
  try {
    const crypto = resolveSessionTransportContextFromMaterial({ rawSession, material });
    if (!crypto.ok) return null;
    const { authority, sessionId, token, signal } = input;
    const signRuntimeCall = () => authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId) }, signal);
    const attach = await buildExistingSessionAttachContext({ rawSession, credentials: null, restrictedRuntimeAdmission: true,
      ...(crypto.mode === 'plain' ? { accountEncryptionMode: 'plain' as const } : { sessionCrypto: crypto.ctx }) });
    const metadata = attach.ok ? attach.attachPayload.snapshot?.metadata : undefined;
    let personModelSelection: SessionModelSelection | undefined;
    if (input.waitingMessageId !== undefined && attach.ok) {
      const readModel = input.readWaitingPersonModel && attach.attachPayload.snapshot?.acceptedTeamCredentialBinding === null;
      const controlMetadata = attach.ownerMetadata?.runtime ?? metadata;
      const { localPersonStopAt } = input;
      let personMessageAt: number | undefined;
      if (readModel || crypto.mode === 'e2ee' || localPersonStopAt !== undefined || controlMetadata?.[SESSION_EXPLICIT_STOP_METADATA_KEY] !== undefined) {
        const { waitingMessageId: localId, requestedAt } = input;
        const activation = rawSession.pendingActivationAuthorization;
        const forWaitingStart = activation?.status === 'waiting' && activation.requestId === localId && activation.requestedAt === requestedAt;
        const proof = await signRuntimeCall();
        const waiting = proof && await runWithServerHttpBaseUrl(authority.projection.serverHttpBaseUrl, () => opensWaitingSessionMessage({
          crypto, token, sessionId, localId, signal, ...(forWaitingStart ? { activationRequestId: localId } : {}),
          readModel,
          resolveAuthorizationHeaders: () => ({ ...proof, Authorization: `Bearer ${token}` }) })).catch(error => {
          signal?.throwIfAborted();
          if (!classifyServerEndpointError(error).retryable) throw error;
          return { transportUnavailable: true as const };
        });
        if (waiting && 'transportUnavailable' in waiting) return { ok: false as const, transportUnavailable: true as const };
        if (crypto.mode === 'e2ee' && !waiting) return { ok: false as const, unopenedMessage: true as const };
        personMessageAt = waiting?.personMessageAt;
        personModelSelection = waiting?.personModelSelection;
        if (forWaitingStart && personMessageAt !== undefined && requestedAt !== undefined && personMessageAt > requestedAt) {
          personMessageAt = undefined;
        }
      }
      const admission = resolveSessionAutoResumeAdmissionV1({ metadata: controlMetadata, archivedAt: rawSession.archivedAt,
        machineAvailable: true, authorityAvailable: controlMetadata != null, personMessageAt, localPersonStopAt });
      if (admission !== 'eligible') return { ok: false as const, resumeRefusal: admission };
    }
    if (!attach.ok) return attach;
    const attached: typeof attach & Readonly<{
      personModelSelection?: SessionModelSelection;
      replaySeedV1?: NonNullable<Awaited<ReturnType<typeof buildScopedMoveRecap>>>;
    }> = { ...attach, ...(personModelSelection ? { personModelSelection } : {}) };
    if (!input.goesOnFromRecap || !metadata) return attached;
    const proof = await signRuntimeCall();
    if (!proof) return null;
    const replaySeedV1 = await runWithServerHttpBaseUrl(authority.projection.serverHttpBaseUrl, () => buildScopedMoveRecap({ ...input.goesOnFromRecap!,
      sessionId, token, headers: { ...proof, Authorization: `Bearer ${token}` }, session: { rawSession, metadata, crypto } }));
    return { ...attached, ...(replaySeedV1 ? { replaySeedV1 } : {}) };
  } catch (error) {
    if (error instanceof SessionMoveRecapUnavailableError) throw error;
    input.signal?.throwIfAborted();
    return null;
  } finally {
    if (material.mode === 'e2ee') material.dataEncryptionKey.fill(0);
  }
}

/**
 * The conversation a new Session is a copy of. This Machine already runs that other Session for the same person, so it
 * reads it with that Session's own kept start. The copy's start names that Session's key, and nobody else's is read.
 */
export async function readCopiedSessionRecap(input: Readonly<{
  requester: ScopedSessionRequester;
  directory: string;
  token: string;
  authority: RestrictedDaemonSessionRead['authority'];
  signal?: AbortSignal;
}>) {
  const { requester: { attribution, startValues }, directory, token, signal } = input;
  const recap = startValues?.recap;
  if (!recap?.copies) return undefined;
  const { sessionId, sessionKeyDigest } = recap.copies;
  const source = (await readKeptScopedSession(sessionId))?.scopedSessionRequester;
  if (!source || source.attribution.serverId !== attribution.serverId || source.attribution.accountId !== attribution.accountId
    || source.attribution.machineId !== attribution.machineId || source.attribution.installationId !== attribution.installationId
    || source.sessionKeyDigest !== sessionKeyDigest) {
    throw new SessionMoveRecapUnavailableError();
  }
  const { serverId, serverHttpBaseUrl } = input.authority.projection;
  const signed = await readScopedSessionHomeAuthority({ token, serverId, serverHttpBaseUrl }, source);
  const read = signed && await resolveRestrictedDaemonSessionAttach({ sessionId, binding: signed.authorization.binding, authority: signed.authority,
    token, signal, sessionKeyDigest: source.sessionKeyDigest, goesOnFromRecap: { directory, recap } });
  if (!read || !read.ok) throw new SessionMoveRecapUnavailableError();
  return 'replaySeedV1' in read ? read.replaySeedV1 : undefined;
}
