import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { readOpenedSessionKeyAuthorship } from '@/sync/encryption/readTransferableSessionDataKey';
import { type V2SessionByIdResponse, V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { AccountModeDowngradeUnverifiedError, type AccountEncryptionIdentity } from '@happier-dev/sync-client';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import {
  createNotAuthenticatedError,
  isAuthenticationResponseStatus,
  isTerminalAuthError,
} from '@/sync/runtime/connectivity/authErrors';
import {
  createSessionDataKeyHydrationPlan,
  hydrateSessionDataKeys,
  readSessionDataKeyCredentialKind,
  type SessionDataKeyHydrationState,
} from '@/sync/encryption/sessionDataKeyHydration';
import { deriveSessionContentAvailability, readBlockedSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { normalizeSessionAccessProjection } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionDetailAccessProjectionVersion } from '@/sync/api/session/sessionDetailAccessProjection';
import { readSessionByIdHttp } from '@/sync/engine/sessions/sessionByIdHttp';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { isSessionTeamAuthenticationRefusalCode } from '@/sync/domains/session/sessionRouteHydrationState';
import { readSessionDetailRefusal } from '@/sync/engine/sessions/sessionHttpCompat';
import { admitExactSessionMode } from '@/sync/domains/session/admitExactSessionMode';
import { openOwnSessionOwnerMetadata, openBoundSessionOwnerMetadata, type OwnerMetadataEncryption } from '@/sync/encryption/openOwnSessionOwnerMetadata';
import type { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import type { Encryption, SessionEncryptionScopeInput } from '@/sync/encryption/encryption';
import { resolveSessionContentReader, type SessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { createSessionEncryptionUnavailableError } from '@/sync/encryption/sessionEncryptionUnavailableError';
import { NativeCryptoWorkerUnavailableError } from '@/sync/encryption/nativeCryptoWorker/types';

import { createServerRequestForExplicitServerScope } from './createServerRequestWithServerScope';
import type { CapturedServerReadTransport } from './capturedServerReadTransport';
import type { ResolvedServerAccountRequestContext } from './resolveServerAccountRequestContext';
import { DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS, type ScopedRpcSessionEncryptionContext } from './serverScopedRpcTypes';
import { SessionSnapshotReadError } from './readSessionSnapshotForAuthority';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

/**
 * The canonical Session data-key hydration outcome for one explicitly scoped Session.
 *
 * `legacy_fallback` is the owner-only historical reader (`legacy_fallback_ready`): a Session a
 * key-holding owner created before per-Session envelopes. It is never a standalone DEK, so it
 * carries no key and must not be transferred (Follow preparation treats it as unavailable).
 */
export type ScopedSessionCryptoContext =
  | Readonly<{ encryptionMode: 'plain'; sessionDataKey: null }>
  | Readonly<{
      encryptionMode: 'e2ee';
      sessionDataKey: Uint8Array;
      viewerRole: 'owner' | 'recipient';
      mayWriteHistoricalRecipientKey?: true;
      boundOwnerMetadata?: NonNullable<Awaited<ReturnType<typeof openBoundSessionOwnerMetadata>>>;
      ownerMetadata?: V2SessionByIdResponse['session']['ownerMetadata'];
      metadataLayoutVersion?: V2SessionByIdResponse['session']['metadataLayoutVersion'];
      authoredBy?: 'account';
    }>
  | Readonly<{ encryptionMode: 'legacy_fallback'; sessionDataKey: null }>
  | Readonly<{ encryptionMode: 'unknown'; sessionDataKey: null; httpStatus?: 404; hydrationState?: SessionDataKeyHydrationState }>;

type ScopedSessionEnvelopeOpener = Encryption['decryptEncryptionKey'];

async function hydrateScopedSessionCryptoContext(params: Readonly<{
  sessionId: string;
  encryptionMode?: 'plain' | 'e2ee';
  dataEncryptionKey: string | null | undefined;
  viewerRole: 'owner' | 'recipient';
  credentials?: AuthCredentials;
  decryptEncryptionKey?: ScopedSessionEnvelopeOpener;
  isCurrent?: () => boolean;
}>): Promise<ScopedSessionCryptoContext> {
  if (params.isCurrent?.() === false) return { encryptionMode: 'unknown', sessionDataKey: null };
  if (params.encryptionMode === 'plain') return { encryptionMode: 'plain', sessionDataKey: null };
  if (!params.decryptEncryptionKey) return { encryptionMode: 'unknown', sessionDataKey: null };
  const sessionDataKeys = new Map<string, Uint8Array>();
  const hydration = await hydrateSessionDataKeys({
    plan: createSessionDataKeyHydrationPlan({
      sessions: [{ id: params.sessionId, encryptionMode: params.encryptionMode,
        dataEncryptionKey: params.dataEncryptionKey, viewerRole: params.viewerRole }],
      credentialKind: readSessionDataKeyCredentialKind(params.credentials),
      sessionDataKeys,
    }),
    encryption: { decryptEncryptionKeys: (values, scope) => Promise.all(values.map(value =>
      params.decryptEncryptionKey!(value, { ...scope, workClass: 'interactive' }))) },
    sessionDataKeys,
    shouldContinue: params.isCurrent,
  });
  if (hydration.stale) return { encryptionMode: 'unknown', sessionDataKey: null };
  const state = hydration.states.get(params.sessionId);
  if (state === 'legacy_fallback_ready') return { encryptionMode: 'legacy_fallback', sessionDataKey: null };
  const sessionDataKey = hydration.sessionKeys.get(params.sessionId);
  return state === 'ready' && sessionDataKey ? { encryptionMode: 'e2ee', sessionDataKey, viewerRole: params.viewerRole }
    : { encryptionMode: 'unknown', sessionDataKey: null, ...(state ? { hydrationState: state } : {}) };
}

/**
 * Installs the Session reader the scoped crypto context selected on the scoped Account
 * encryption owner: the standalone DEK, or `null` for the owner-only historical reader.
 * Returns false when there is no reader to install.
 */
export async function initializeScopedSessionReader(params: Readonly<{
  sessionId: string;
  serverId: string;
  context: ScopedSessionCryptoContext;
  encryption: Readonly<{
    initializeSessions: (keys: Map<string, Uint8Array | null>, scope?: SessionEncryptionScopeInput) => Promise<unknown>;
  }>;
}>): Promise<boolean> {
  if (params.context.encryptionMode !== 'e2ee' && params.context.encryptionMode !== 'legacy_fallback') return false;
  const mayRefreshOwnKey = params.context.encryptionMode === 'e2ee' && params.context.viewerRole === 'owner';
  await params.encryption.initializeSessions(
    new Map([[params.sessionId, params.context.sessionDataKey]]),
    { serverId: params.serverId, ...(mayRefreshOwnKey ? { mayRefreshOwnKey: () => true } : {}),
      ...(params.context.encryptionMode === 'e2ee' && params.context.mayWriteHistoricalRecipientKey
        ? { mayWriteHistoricalRecipientKey: () => true } : {}) },
  );
  return true;
}

async function fetchSessionCryptoContext(params: Readonly<SessionAddress & {
  serverUrl: string;
  runtimeOrigin?: string;
  homeCarrier?: HomeCarrier;
  certificateEndpoint?: PreparedHomeCertificateEndpoint;
  token: string;
  credentials?: AuthCredentials;
  encryption?: (Pick<ScopedRpcSessionEncryptionContext, 'getSessionEncryption'> & OwnerMetadataEncryption) | null;
  decryptEncryptionKey?: ScopedSessionEnvelopeOpener;
  timeoutMs: number;
  explicitRetry?: true;
  requireOwnBoundKey?: true;
  signal?: AbortSignal;
  readTransport?: CapturedServerReadTransport;
}>): Promise<ScopedSessionCryptoContext> {
  try {
    throwIfAborted(params.signal);
    const request = createServerRequestForExplicitServerScope({
      serverUrl: params.serverUrl,
      token: params.token,
      ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
      ...(params.homeCarrier ? { homeCarrier: params.homeCarrier } : {}),
      ...(params.certificateEndpoint ? { certificateEndpoint: params.certificateEndpoint } : {}),
    });
    const response = await readSessionByIdHttp({ sessionId: params.sessionId, serverId: params.serverId,
      token: params.token, request: (path, init) => request(path, init, params.explicitRetry ? { retry: 'none' } : undefined),
      readTransport: params.readTransport, accessProjectionVersion: readSessionDetailAccessProjectionVersion(params.serverId),
      timeoutMs: params.timeoutMs, signal: params.signal, retry: params.explicitRetry ? 'none' : undefined });
    if (!response.ok) {
      const refusal = readSessionDetailRefusal(response.status, response.body);
      if (refusal && isSessionTeamAuthenticationRefusalCode(refusal.errorCode)) {
        const signInTeamId = 'signInTeamId' in refusal ? refusal.signInTeamId : undefined;
        throw new SessionSnapshotReadError(refusal.errorCode, response.status, signInTeamId);
      }
      if (isAuthenticationResponseStatus(response.status)) {
        throw createNotAuthenticatedError(response.status);
      }
      return { encryptionMode: 'unknown', sessionDataKey: null, ...(response.status === 404 ? { httpStatus: 404 as const } : {}) };
    }

    const body = response.body;
    throwIfAborted(params.signal);
    const parsed = answerReader(V2SessionByIdResponseSchema).safeParse(body);
    if (!parsed.success) return { encryptionMode: 'unknown', sessionDataKey: null };
    const session: V2SessionByIdResponse['session'] = parsed.data.session;
    if (!session) return { encryptionMode: 'unknown', sessionDataKey: null };
    if (normalizeId(session.id) !== params.sessionId) return { encryptionMode: 'unknown', sessionDataKey: null };
    if (params.requireOwnBoundKey && session.encryptionMode !== 'e2ee') return { encryptionMode: 'unknown', sessionDataKey: null };

    const access = normalizeSessionAccessProjection(session, { allowLegacy: true });
    const ownerMetadata = session.encryptionMode === 'plain' && session.metadataLayoutVersion === 1 && session.ownerMetadata?.t === 'encrypted'
      ? await openOwnSessionOwnerMetadata({ envelope: session.ownerMetadata, credentials: params.credentials,
        encryption: params.encryption ?? null, signal: params.signal })
      : null;
    const encryptionMode = admitExactSessionMode({ sessionId: params.sessionId, serverId: params.serverId,
      reported: session.encryptionMode === 'plain' ? 'plain' : 'e2ee',
      dataEncryptionKey: session.dataEncryptionKey,
      admittedE2ee: session.encryptionMode === 'plain' && params.encryption?.getSessionEncryption(params.sessionId) != null,
      openedOwnerRecord: ownerMetadata ? { sessionId: params.sessionId, metadata: ownerMetadata } : null,
    });
    const crypto = await hydrateScopedSessionCryptoContext({ sessionId: session.id, encryptionMode,
      dataEncryptionKey: session.dataEncryptionKey,
      viewerRole: access?.role === 'owner' ? 'owner' : 'recipient',
      credentials: params.credentials, decryptEncryptionKey: params.decryptEncryptionKey,
      isCurrent: () => !params.signal?.aborted });
    if (crypto.encryptionMode !== 'e2ee') return crypto;
    const binding = { ...crypto, ownerMetadata: session.ownerMetadata,
      metadataLayoutVersion: session.metadataLayoutVersion, authoredBy: readOpenedSessionKeyAuthorship(session.dataEncryptionKey),
      ...(access?.role === 'recipient' && access.capabilities.submitAgentInput ? { mayWriteHistoricalRecipientKey: true as const } : {}) };
    if (params.requireOwnBoundKey) {
      let owner: Awaited<ReturnType<typeof openBoundSessionOwnerMetadata>> = null;
      try {
        if (binding.viewerRole === 'owner') owner = await openBoundSessionOwnerMetadata({ sessionId: session.id, key: binding,
          envelope: binding.ownerMetadata, credentials: params.credentials, encryption: params.encryption ?? null, signal: params.signal });
        return owner ? { ...binding, boundOwnerMetadata: owner } : { encryptionMode: 'unknown', sessionDataKey: null };
      } finally {
        if (!owner) binding.sessionDataKey.fill(0);
      }
    }
    return binding;
  } catch (error) {
    if (isTerminalAuthError(error) || error instanceof NativeCryptoWorkerUnavailableError
      || error instanceof AccountModeDowngradeUnverifiedError || error instanceof SessionSnapshotReadError) {
      throw error;
    }
    return { encryptionMode: 'unknown', sessionDataKey: null };
  }
}

export async function resolveScopedSessionCryptoContext(params: Readonly<SessionAddress & {
  serverUrl: string;
  runtimeOrigin?: string;
  homeCarrier?: HomeCarrier;
  certificateEndpoint?: PreparedHomeCertificateEndpoint;
  token: string;
  /** The exact scope's stored credentials; the bearer `token` identifies the in-flight operation. */
  credentials?: AuthCredentials;
  encryption?: (Pick<ScopedRpcSessionEncryptionContext, 'getSessionEncryption'> & OwnerMetadataEncryption) | null;
  decryptEncryptionKey?: ScopedSessionEnvelopeOpener;
  timeoutMs?: number;
  explicitRetry?: true;
  requireOwnBoundKey?: true;
  signal?: AbortSignal;
  readTransport?: CapturedServerReadTransport;
}>): Promise<ScopedSessionCryptoContext> {
  const sessionId = normalizeId(params.sessionId);
  const serverId = normalizeId(params.serverId);
  const token = String(params.token ?? '');
  const timeoutMs = typeof params.timeoutMs === 'number' && params.timeoutMs > 0 ? params.timeoutMs : DEFAULT_SERVER_SCOPED_RPC_TIMEOUT_MS;
  // Share only the captured raw observation. Each caller's encryption owner opens
  // and admits its own envelope; a token alone does not identify that crypto owner.
  return await fetchSessionCryptoContext({
      serverId,
      serverUrl: params.serverUrl,
      ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
      ...(params.homeCarrier ? { homeCarrier: params.homeCarrier } : {}),
      ...(params.certificateEndpoint ? { certificateEndpoint: params.certificateEndpoint } : {}),
      token,
      ...(params.credentials ? { credentials: params.credentials } : {}),
      sessionId,
      encryption: params.encryption,
      decryptEncryptionKey: params.decryptEncryptionKey,
      timeoutMs,
      ...(params.explicitRetry ? { explicitRetry: true } : {}),
      requireOwnBoundKey: params.requireOwnBoundKey,
      ...(params.signal ? { signal: params.signal } : {}),
      readTransport: params.readTransport,
    });
}

type ScopedSessionEncryptionContext = Extract<ResolvedServerAccountRequestContext, { scope: 'scoped' }>;

/**
 * The Session reader for one Session under a captured Account authority.
 *
 * Every scoped context carries a fresh Account encryption owner with no Session readers
 * installed, so a reader is hydrated on demand from the Session's published data-key
 * envelope (or the owner-only historical reader) and installed on that same owner. A
 * Session with no openable reader fails with the typed unavailable error: it is never
 * reported as missing, and never sealed with the Account-scoped reader or as plaintext.
 */
export async function resolveScopedSessionEncryption(params: Readonly<{
  context: ScopedSessionEncryptionContext;
  sessionId: string;
  requireOwnBoundKey?: true;
  signal?: AbortSignal;
  /** Exact-scope admission already performed by the Session reader; never a list-row projection. */
  admittedSession?: Readonly<{
    id: string;
    encryptionMode: 'plain' | 'e2ee';
    dataEncryptionKey: string | null;
    viewerRole: 'owner' | 'recipient';
    isCurrent: () => boolean;
  }>;
  /**
   * The caller operation's Account currentness owner. Read only when a missing envelope needs the
   * viewer's recipient readiness to name its remedy; it never opens anything.
   */
  readAccountCurrentness?: () => Promise<AccountEncryptionIdentity>;
}>): Promise<SessionEncryption> {
  const reader = await resolveScopedSessionContentReader(params);
  if (!reader && params.requireOwnBoundKey) throw Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' });
  if (!reader) throw createSessionEncryptionUnavailableError(params.sessionId, 'scoped_session_encryption_unavailable');
  return reader;
}

async function resolveScopedSessionContentReader(
  params: Omit<Parameters<typeof resolveScopedSessionEncryption>[0], 'context'> & Readonly<{
    context: Omit<ScopedSessionEncryptionContext, 'encryption'> & Readonly<{ encryption: SessionContentReader | null }>;
  }>,
): Promise<SessionEncryption | null> {
  const { context, sessionId, admittedSession, requireOwnBoundKey, signal } = params;
  const assertCurrent = () => {
    if (admittedSession && (admittedSession.id !== sessionId || !admittedSession.isCurrent())) {
      throw createSessionEncryptionUnavailableError(sessionId, 'scoped_session_encryption_unavailable');
    }
  };
  assertCurrent();
  const encryption = context.encryption;
  if (!encryption) throw createSessionEncryptionUnavailableError(sessionId, 'scoped_session_encryption_unavailable');
  const existing = encryption.getSessionEncryption(sessionId);
  if (existing && !requireOwnBoundKey) return existing;
  const cryptoContext = admittedSession && !requireOwnBoundKey ? await hydrateScopedSessionCryptoContext({
    sessionId, encryptionMode: admittedSession.encryptionMode, dataEncryptionKey: admittedSession.dataEncryptionKey,
    viewerRole: admittedSession.viewerRole, credentials: context.credentials,
    decryptEncryptionKey: (value, scope) => encryption.decryptEncryptionKey(value, {
      ...scope, serverId: context.targetServerId,
    }), isCurrent: admittedSession.isCurrent,
  }) : await resolveScopedSessionCryptoContext({
    serverId: context.targetServerId,
    serverUrl: context.targetServerUrl,
    ...(context.runtimeOrigin ? { runtimeOrigin: context.runtimeOrigin } : {}),
    ...(context.homeCarrier ? { homeCarrier: context.homeCarrier } : {}),
    ...(context.certificateEndpoint ? { certificateEndpoint: context.certificateEndpoint } : {}),
    token: context.token,
    ...(context.credentials ? { credentials: context.credentials } : {}),
    sessionId,
    timeoutMs: context.timeoutMs,
    readTransport: context.readTransport,
    requireOwnBoundKey,
    signal,
    encryption,
    decryptEncryptionKey: (value, scope) => encryption.decryptEncryptionKey(value, {
      ...scope, serverId: context.targetServerId,
    }),
  });
  assertCurrent();
  if (requireOwnBoundKey && cryptoContext.encryptionMode !== 'e2ee') return null;
  if (cryptoContext.encryptionMode === 'plain') return null;
  const installed = await initializeScopedSessionReader({
    sessionId,
    serverId: context.targetServerId,
    context: cryptoContext,
    encryption,
  });
  assertCurrent();
  const sessionEncryption = installed ? encryption.getSessionEncryption(sessionId) : null;
  if (!sessionEncryption) {
    // Keep the hydration owner's settled reason, with the Account owner's recipient readiness
    // for a missing envelope (pending, setup required, or repair).
    const hydrationState = cryptoContext.encryptionMode === 'unknown' ? cryptoContext.hydrationState : undefined;
    const recipientReadiness = hydrationState === 'missing_envelope' && params.readAccountCurrentness
      ? await readRecipientEnvelopeReadiness(params.readAccountCurrentness) : undefined;
    const availability = hydrationState
      ? readBlockedSessionContentAvailability(deriveSessionContentAvailability({ hydrationState, recipientReadiness }))
      : null;
    throw createSessionEncryptionUnavailableError(sessionId, 'scoped_session_encryption_unavailable', availability ?? undefined);
  }
  return sessionEncryption;
}

/** The Account owner's recipient readiness: observed, or carried by its readiness refusal. */
async function readRecipientEnvelopeReadiness(read: () => Promise<AccountEncryptionIdentity>) {
  try {
    return (await read()).recipientEnvelopeReadiness;
  } catch (error) {
    const { AccountEncryptionCurrentnessReadinessError } = await import('@/sync/api/account/apiAccountEncryptionMode');
    if (error instanceof AccountEncryptionCurrentnessReadinessError) return error.recipientEnvelopeReadiness;
    if (isTerminalAuthError(error)) throw error;
    // Without an answer the refusal keeps the default reason; it still fails closed.
    return undefined;
  }
}

/**
 * A Session-reader source for consumers that seal or open one Session's content under a
 * captured Account authority. A plain Account's kept keys only open: sealing with them is refused.
 * `null` when this device holds no Account keys.
 */
export function createScopedSessionEncryptionSource(context: ScopedSessionEncryptionContext): Readonly<{
  getSessionEncryption: (sessionId: string) => SessionEncryption | Promise<SessionEncryption | null>;
}> | null {
  const encryption = resolveSessionContentReader<SessionContentReader>(context.encryption, context.targetServerId);
  if (!encryption) return null;
  return {
    getSessionEncryption: (sessionId) => encryption.getSessionEncryption(sessionId)
      ?? resolveScopedSessionContentReader({ context: { ...context, encryption }, sessionId }),
  };
}
