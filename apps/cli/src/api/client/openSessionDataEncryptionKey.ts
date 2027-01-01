import type { StoredCredentials } from '@/persistence';
import { readSessionMetadataLayoutVersion } from '@/session/metadata/sessionMetadataLayout';

import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveChildSessionDataKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { readOwnSessionMachineIdV1, sessionKeyAgreesWithOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { readSessionKeyBoundSharedMetadataV1, type SessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { decodeBase64, decrypt } from '../encryption';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { openOwnResourceDataKeyEnvelope, openPredecessorResourceDataKeyEnvelopeFromHistory,
  openResourceDataKey, ResourceDataKeyUnavailableError, type ResourceDataKeyHistory } from '../encryption/resourceDataKey';

export function openSessionDataEncryptionKey(params: {
  credential: StoredCredentials;
  encryptedDataEncryptionKeyBase64: unknown;
  /** A read's already-read recovery history, for a key sealed before a recovery-key replacement. */
  predecessorHistory?: RecoverySelectedResealHistory;
}): Uint8Array | null {
  const encryption = params.credential.encryption;
  if (!encryption) return null;
  const encryptedBase64 = params.encryptedDataEncryptionKeyBase64;
  if (typeof encryptedBase64 !== 'string' || encryptedBase64.length === 0) {
    return null;
  }

  try {
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(encryptedBase64);
    const current = envelope ? openOwnResourceDataKeyEnvelope({ credentials: params.credential, envelope, purpose: 'session' }) : null;
    return current ?? (params.predecessorHistory ? openPredecessorResourceDataKeyEnvelopeFromHistory({ credentials: params.credential,
      dataEncryptionKey: encryptedBase64, purpose: 'session', history: params.predecessorHistory }) : null);
  } catch (error) {
    if (error instanceof PairingContentRelinkRequiredError) throw error;
    return null;
  }
}

export type ServedSessionKeyRow = Readonly<{
  id?: unknown;
  dataEncryptionKey?: unknown;
  metadata?: unknown;
  metadataLayoutVersion?: unknown;
  effectiveAccess?: unknown;
  share?: unknown;
  /** Only the Session's owner is served this. */
  ownerMetadata?: unknown;
}>;

export type AdmittedSessionDataKey = Readonly<{ sessionId: string; dataKey: Uint8Array }>;

export function readProtectedSessionDataKeyScope(credential: StoredCredentials | null | undefined) {
  if (!credential) return null;
  const { encryption, requesterSessionCredentialScope } = credential;
  return encryption?.type === 'dataKey' && !encryption.contentRoot && requesterSessionCredentialScope?.requesterSession
    ? requesterSessionCredentialScope
    : null;
}

export type SessionKeyCustody = 'current' | 'predecessor';

/** A step Session of the encrypted Run this computer holds the key of, or a Session its start named. The guest's Account keys never come here. */
export function openHeldWorkflowStepSessionKey(credential: StoredCredentials, session: ServedSessionKeyRow | undefined): Uint8Array | null {
  const heldRun = credential.heldWorkflowRun;
  if (!heldRun || typeof session?.id !== 'string') return null;
  const named = heldRun.birth.namedSessions?.find(({ sessionId }) => sessionId === session.id);
  if (named) return proveServedSessionDataKey(session, decodeBase64(named.dataKey))?.dataKey ?? null;
  const runDataKey = decodeBase64(heldRun.birth.runDataKey);
  try {
    return proveServedSessionDataKey(session, deriveChildSessionDataKeyV1(runDataKey, session.id))?.dataKey ?? null;
  } finally {
    runDataKey.fill(0);
  }
}

/** Carries the key's read or write eligibility and any authenticated Account authorship. */
export async function openServedSessionDataEncryptionKey(params: Readonly<{
  credential: StoredCredentials;
  session?: ServedSessionKeyRow;
  admittedSessionDataKey?: AdmittedSessionDataKey;
  /** The caller supplies recovery history when its admitted operation can open a historical copy. */
  history?: ResourceDataKeyHistory;
}>): Promise<Readonly<{ key: Uint8Array; custody: SessionKeyCustody; authoredBy?: 'account' }> | null> {
  const { credential, session, admittedSessionDataKey, history } = params;
  const dataEncryptionKey = session?.dataEncryptionKey;
  const protectedSessionId = readProtectedSessionDataKeyScope(credential)?.requesterSession?.sessionId;
  if (protectedSessionId) {
    if (session?.id !== protectedSessionId || typeof dataEncryptionKey !== 'string') return null;
    const tag = readEncryptedDataKeyEnvelopeV1Base64Tag(dataEncryptionKey);
    if (!admittedSessionDataKey && tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
      const legacyDataKey = openSessionDataEncryptionKey({
        credential, encryptedDataEncryptionKeyBase64: dataEncryptionKey,
      });
      const key = readSessionMetadataLayoutVersion(session.metadataLayoutVersion) === 0
        ? legacyDataKey
        : proveServedSessionDataKey(session, legacyDataKey)?.dataKey ?? null;
      return key ? { key, custody: 'current' } : null;
    }
    if (admittedSessionDataKey?.sessionId !== protectedSessionId || tag === null) return null;
    const key = proveServedSessionDataKey(session, admittedSessionDataKey.dataKey)?.dataKey;
    return key ? { key, custody: 'current' } : null;
  }
  const stepSessionKey = openHeldWorkflowStepSessionKey(credential, session);
  if (stepSessionKey) return { key: stepSessionKey, custody: 'current' };
  if (!credential.encryption || typeof dataEncryptionKey !== 'string') return null;
  try {
    const opened = await openResourceDataKey({ credentials: credential, mode: 'e2ee', dataEncryptionKey,
      purpose: 'session', history });
    if (opened.mode !== 'e2ee') return null;
    return { key: opened.dataKey, custody: opened.historical ? 'predecessor' : 'current',
      ...(opened.authoredBy ? { authoredBy: opened.authoredBy } : {}) };
  } catch (error) {
    if (error instanceof ResourceDataKeyUnavailableError) return null;
    throw error;
  }
}

type ProvenSessionDataKey = Readonly<{ dataKey: Uint8Array; sharedMetadata: SessionSharedMetadataV1 }>;

/**
 * Opens the Session key the Home served for a reseal and proves it is this Session's: it must
 * open the served metadata into strict layout-1 shared metadata. Every path that seals the key
 * to someone else, or states a share under it, opens it here.
 */
export async function openSessionDataEncryptionKeyForReseal(params: Readonly<{
  credential: StoredCredentials;
  session: ServedSessionKeyRow;
  signal?: AbortSignal;
  history?: ResourceDataKeyHistory;
  beforeRequest?: () => void;
  expectedOwnerMachineId?: string;
}>): Promise<(ProvenSessionDataKey & Readonly<{ renewedDataEncryptionKey?: string }>) | null> {
  const { credential, session, signal } = params;
  const open = async (history: ResourceDataKeyHistory) => {
    let opened = await openServedSessionDataEncryptionKey({ credential, session });
    let renewedDataEncryptionKey: string | null = null;
    if (!opened && typeof session.id === 'string' && typeof session.dataEncryptionKey === 'string') {
      // The owner needs a current copy before sealing the key onward.
      const { isOwnServedSession, refreshOwnSessionDataKey } = await import('../session/refreshOwnSessionDataKey');
      if (!readProtectedSessionDataKeyScope(credential) && isOwnServedSession(session)) {
        renewedDataEncryptionKey = await refreshOwnSessionDataKey({
          credentials: credential, sessionId: session.id, session, history, signal, beforeRequest: params.beforeRequest,
        });
        if (renewedDataEncryptionKey) {
          opened = await openServedSessionDataEncryptionKey({ credential, session: { ...session, dataEncryptionKey: renewedDataEncryptionKey } });
        }
      }
    }
    const proven = proveServedSessionDataKey(session, opened?.key ?? null);
    if (!proven) return null;
    if (!await sessionDataKeyAgreesWithServedOwnerMetadata({ credential, session, dataKey: proven.dataKey,
      authoredBy: opened?.authoredBy, history, expectedOwnerMachineId: params.expectedOwnerMachineId })) {
      proven.dataKey.fill(0);
      return null;
    }
    return renewedDataEncryptionKey ? { ...proven, renewedDataEncryptionKey } : proven;
  };
  if (params.history) return await open(params.history);
  const { withCliReadRecoveryHistory } = await import('./accountKvJsonTransport');
  return await withCliReadRecoveryHistory({ credentials: credential, signal }, open);
}

/** Opens the owner record with the Account's current and predecessor material before a transfer. */
export async function sessionDataKeyAgreesWithServedOwnerMetadata(params: Readonly<{
  credential: StoredCredentials;
  session: ServedSessionKeyRow;
  sessionId?: string;
  dataKey: Uint8Array;
  authoredBy?: 'account';
  history?: ResourceDataKeyHistory;
  expectedOwnerMachineId?: string;
}>): Promise<boolean> {
  const { credential, session, dataKey, authoredBy, history, sessionId = typeof session.id === 'string' ? session.id : '' } = params;
  const provenance = { authoredBy, metadataLayoutVersion: session.metadataLayoutVersion };
  const ownerMetadata = sessionId && session.ownerMetadata
    ? await (await import('@/session/transport/encryption/sessionEncryptionContext')).readSessionOwnerMetadataWithHistory({
        credentials: credential, rawSession: session, accountEncryptionMode: 'e2ee', history,
      })
    : null;
  return (params.expectedOwnerMachineId === undefined || readOwnSessionMachineIdV1(sessionId, ownerMetadata) === params.expectedOwnerMachineId)
    && sessionKeyAgreesWithOwnerMetadataV1(ownerMetadata, sessionId, dataKey, provenance);
}

/**
 * A served envelope alone only shows that somebody knew the Account's public key. This key is the
 * Session's when the Account's own key opens the Session, or its sealed owner metadata names the key.
 */
export async function isSessionDataKeyNamedByOwner(params: Readonly<{
  credential: StoredCredentials;
  session: ServedSessionKeyRow;
  sessionId: string;
  dataKey: Uint8Array;
  history?: ResourceDataKeyHistory;
}>): Promise<boolean> {
  const { credential, session, sessionId, dataKey, history } = params;
  if (session.dataEncryptionKey == null) return true;
  const { readSessionOwnerMetadataWithHistory } = await import('@/session/transport/encryption/sessionEncryptionContext');
  const ownerMetadata = await readSessionOwnerMetadataWithHistory({
    credentials: credential, rawSession: session, accountEncryptionMode: 'e2ee', history,
  });
  // A digest without the Session's id only repeats the key the Home served for an older Session.
  return ownerMetadata?.sessionId === sessionId && ownerMetadata.sessionKeyDigest !== undefined
    && sessionKeyAgreesWithOwnerMetadataV1(ownerMetadata, sessionId, dataKey);
}

function proveServedSessionDataKey(session: ServedSessionKeyRow, dataKey: Uint8Array | null): ProvenSessionDataKey | null {
  if (!dataKey || typeof session.metadata !== 'string') return null;
  let decryptedMetadata: unknown;
  try {
    decryptedMetadata = decrypt(dataKey, 'dataKey', decodeBase64(session.metadata));
  } catch {
    return null;
  }
  const sharedMetadata = readSessionKeyBoundSharedMetadataV1({
    metadataLayoutVersion: session.metadataLayoutVersion,
    decryptedMetadata,
  });
  return sharedMetadata ? { dataKey, sharedMetadata } : null;
}
