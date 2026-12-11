import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
  ACCOUNT_RECOVERY_HISTORY_PATH_V1, AccountRecoveryHistoryReadResponseV1Schema,
  readVerifiedAccountRecoveryHistoryCapsuleV1,
  type AccountRecoveryHistoryReadRequestV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { clearRecoverySelectedResealHistory, openAccountRecoveryHistoryLegacySecretV1, openAccountRecoveryHistoryV1,
  type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

type HistoryRead = Readonly<{
  homeId: string;
  accountId: string;
  contentRoot: Uint8Array;
  read: (path: string, body: AccountRecoveryHistoryReadRequestV1) => Promise<unknown>;
}>;

async function readVerifiedHistory(input: HistoryRead & (
  Readonly<{ locator: Uint8Array }> | Readonly<{ locator?: Uint8Array; signingKeyFingerprint: string }>
)) {
  const { homeId, accountId, locator } = input;
  const raw = await input.read(ACCOUNT_RECOVERY_HISTORY_PATH_V1, {
    homeId, accountId, ...(locator ? { locator: encodeBase64(locator, 'base64url') } : {}),
  });
  if (raw === null) return null;
  const response = AccountRecoveryHistoryReadResponseV1Schema.parse(raw);
  const verifiedLocator = locator ?? decodeBase64(response.binding.ed25519Pk, 'base64url');
  if ('signingKeyFingerprint' in input
    && computeAccountEncryptionMigrateKeyFingerprintV1(verifiedLocator) !== input.signingKeyFingerprint) return null;
  return await readVerifiedAccountRecoveryHistoryCapsuleV1(response, { homeId, accountId, locator: verifiedLocator });
}

export async function readCliAccountRecoveryContentHistory(input: HistoryRead & Readonly<{ locator: Uint8Array }>): Promise<Readonly<{
  legacyContentKey: Uint8Array; accountXWingPublicKey: string;
}> | null> {
  const verified = await readVerifiedHistory(input);
  if (!verified) return null;
  const history = openAccountRecoveryHistoryV1({ scope: verified.scope, contentRoot: input.contentRoot, capsule: verified.capsule });
  if (!history) return null;
  for (const root of history.predecessorContentRoots) root.fill(0);
  return { legacyContentKey: history.legacyContentKey, accountXWingPublicKey: verified.binding.xWingDraft11Pk };
}

/** Borrow selected predecessor custody from this Home's current signed history. */
export async function readCliAccountRecoveryResealHistory(input: HistoryRead & Readonly<{
  locator?: Uint8Array;
  signingKeyFingerprint: string | null;
  rotatedContentKeyFingerprint: string;
  recoverySecret?: Uint8Array;
}>): Promise<RecoverySelectedResealHistory | null> {
  const { locator, signingKeyFingerprint } = input;
  if (!signingKeyFingerprint || locator && computeAccountEncryptionMigrateKeyFingerprintV1(locator) !== signingKeyFingerprint) return null;
  const verified = await readVerifiedHistory({ ...input, signingKeyFingerprint });
  if (!verified || computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(verified.binding.xWingDraft11Pk, 'base64url'))
    !== input.rotatedContentKeyFingerprint) return null;
  const history = openAccountRecoveryHistoryV1({ ...verified, contentRoot: input.contentRoot });
  if (!history || !input.recoverySecret) return history;
  const legacySecretboxKey = openAccountRecoveryHistoryLegacySecretV1({ ...verified, recoverySecret: input.recoverySecret });
  return legacySecretboxKey ? { ...history, legacySecretboxKey } : history;
}

export async function withCliAccountPredecessorHistory<T>(
  read: (() => Promise<RecoverySelectedResealHistory | null>) | undefined,
  use: (history: RecoverySelectedResealHistory) => T,
): Promise<Awaited<T> | null> {
  const history = await read?.();
  if (!history) return null;
  try {
    return await use(history);
  } finally {
    clearRecoverySelectedResealHistory(history);
  }
}
