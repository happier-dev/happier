import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import {
  readResourceBirthRecipientStateV1,
  requireAccountSealCurrentnessProofV1,
} from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import { admitAccountWritePolicy, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { admitCliReportedAccountMode, CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import type { StoredCredentials } from '@/persistence';
import { fetchServerFeaturesSnapshot, readServerFeaturesAfterHomeReconnect, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import {
  AccountEncryptionCurrentnessUnavailableError,
  fetchAccountEncryptionCurrentness,
} from '@/api/client/connectedServiceCredentialApi';
import { assertSessionEncryptionModeAllowedByEffectiveClientRequirement } from '@/settings/accountSettings/resolveEffectiveClientEncryptionRequirement';

export type DesiredSessionCreateEncryptionModeResult = Readonly<{
  desiredSessionEncryptionMode: 'e2ee' | 'plain';
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  accountWritePolicy: AdmittedAccountWritePolicy;
  serverSupportsFeatureSnapshot: boolean;
  serverFeaturesSnapshot: CliServerFeaturesSnapshot;
  storagePolicy: 'required_e2ee' | 'optional' | 'plaintext_only';
}>;

/**
 * The preflight either resolves the Session mode or reports that the Account
 * currentness read could not be served. Client encryption-requirement
 * refusals still throw: they are decisions, not
 * transport outcomes. Callers retain this phase and cause separately from
 * Session creation while preserving stable authentication refusals.
 */
export type SessionCreateEncryptionModeResolution =
  | (Readonly<{ status: 'resolved' }> & DesiredSessionCreateEncryptionModeResult)
  | Readonly<{
      status: 'currentness_unavailable';
      error: AccountEncryptionCurrentnessUnavailableError;
    }>;

export async function resolveSessionCreateEncryptionMode(params: Readonly<{
  credentials: StoredCredentials;
  serverBaseUrl: string;
  accountEncryptionCurrentness?: AccountEncryptionCurrentnessResponse;
  serverFeaturesSnapshot?: Extract<CliServerFeaturesSnapshot, { status: 'ready' }>;
  acceptedOfflineAccountMode?: AccountEncryptionCurrentnessResponse['mode'];
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
}>): Promise<SessionCreateEncryptionModeResolution> {
  params.signal?.throwIfAborted();
  const readCurrentness = () => exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, () => fetchAccountEncryptionCurrentness({
    token: params.credentials.token, credentials: params.credentials, serverBaseUrl: params.serverBaseUrl,
    ...(params.signal ? { signal: params.signal } : {}),
  }));
  // Both observations belong to this creation preflight, but neither consumes
  // the other. Join their lifetimes before deciding the mode or exposing failure.
  const [featuresResult, accountResult] = await Promise.allSettled([
    params.serverFeaturesSnapshot ?? readServerFeaturesAfterHomeReconnect(params.homeReadConnection, params.signal,
      () => fetchServerFeaturesSnapshot({ serverUrl: params.serverBaseUrl, signal: params.signal })),
    params.accountEncryptionCurrentness
      ? Promise.resolve(params.accountEncryptionCurrentness)
      : readCurrentness(),
  ]);
  params.signal?.throwIfAborted();
  if (featuresResult.status === 'rejected') throw featuresResult.reason;
  if (accountResult.status === 'rejected') {
    if (accountResult.reason instanceof AccountEncryptionCurrentnessUnavailableError) {
      return { status: 'currentness_unavailable', error: accountResult.reason };
    }
    throw accountResult.reason;
  }
  const featuresSnapshot = featuresResult.value;
  const serverSupportsFeatureSnapshot = featuresSnapshot.status === 'ready';
  const storagePolicy: 'required_e2ee' | 'optional' | 'plaintext_only' =
    featuresSnapshot.status === 'ready'
      ? featuresSnapshot.features.capabilities.encryption.storagePolicy
      : 'required_e2ee';

  let accountEncryptionCurrentness = accountResult.value;
  let desiredSessionEncryptionMode = params.acceptedOfflineAccountMode
    ?? (storagePolicy === 'plaintext_only' ? 'plain' : storagePolicy === 'optional' ? accountEncryptionCurrentness.mode : 'e2ee');
  // A plain Account observation has already passed admission. The Home's separate
  // storage policy can also request plain even when the Account reports E2EE.
  if (desiredSessionEncryptionMode === 'plain' && accountEncryptionCurrentness.mode !== 'plain') {
    try {
      await admitCliReportedAccountMode(desiredSessionEncryptionMode, params.credentials);
    } catch (error) {
      if (params.acceptedOfflineAccountMode || !(error instanceof CliAccountModeDowngradeUnverifiedError)) throw error;
      // The Account stays encrypted, so its Session does too. The Home names its own rule, which may have
      // changed since this snapshot.
      desiredSessionEncryptionMode = 'e2ee';
    }
    params.signal?.throwIfAborted();
  }
  assertSessionEncryptionModeAllowedByEffectiveClientRequirement(desiredSessionEncryptionMode);
  // A push announces enrollment without its signed proof. Read the full witness
  // with the same bearer before preparing a local birth under that Account key.
  if (params.accountEncryptionCurrentness && desiredSessionEncryptionMode === 'e2ee'
    && accountEncryptionCurrentness.mode === 'e2ee'
    && readResourceBirthRecipientStateV1(accountEncryptionCurrentness) === 'current'
    && !accountEncryptionCurrentness.rotatedContentKeyFingerprint
    && !accountEncryptionCurrentness.signedXWingRecipient
    && accountEncryptionCurrentness.recipientEnvelopeReadiness?.status !== 'unavailable') {
    try {
      accountEncryptionCurrentness = await readCurrentness();
    } catch (error) {
      params.signal?.throwIfAborted();
      if (error instanceof AccountEncryptionCurrentnessUnavailableError) {
        return { status: 'currentness_unavailable', error };
      }
      throw error;
    }
    params.signal?.throwIfAborted();
    // An announced current key cannot be replaced with a predecessor birth.
    // Rotated births prove possession with their pinned local content root.
    if (accountEncryptionCurrentness.mode !== 'e2ee' || !accountEncryptionCurrentness.rotatedContentKeyFingerprint) {
      requireAccountSealCurrentnessProofV1(accountEncryptionCurrentness);
    }
  }
  return {
    status: 'resolved',
    desiredSessionEncryptionMode,
    accountEncryptionCurrentness,
    // The released currentness response predates the write-format stamp.
    accountWritePolicy: admitAccountWritePolicy({
      mode: accountEncryptionCurrentness.mode,
      accountScopedWriteV2At: accountEncryptionCurrentness.accountScopedWriteV2At ?? null,
    }),
    serverSupportsFeatureSnapshot,
    serverFeaturesSnapshot: featuresSnapshot,
    storagePolicy,
  };
}
