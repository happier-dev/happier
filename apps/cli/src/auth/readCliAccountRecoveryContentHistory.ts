import {
  ACCOUNT_RECOVERY_HISTORY_PATH_V1, AccountRecoveryHistoryReadResponseV1Schema,
  computeAccountRecoveryHistoryDigestV1, verifyAccountRecoveryRotationBindingV1,
  type AccountRecoveryHistoryReadRequestV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { openAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

export async function readCliAccountRecoveryContentHistory(input: Readonly<{
  homeId: string;
  accountId: string;
  locator: Uint8Array;
  contentRoot: Uint8Array;
  read: (path: string, body: AccountRecoveryHistoryReadRequestV1) => Promise<unknown>;
}>): Promise<Readonly<{ legacyContentKey: Uint8Array; accountXWingPublicKey: string }> | null> {
  const { homeId, accountId, locator } = input;
  const ed25519Pk = encodeBase64(locator, 'base64url');
  const { historyCapsule, ...proof } = AccountRecoveryHistoryReadResponseV1Schema.parse(await input.read(
    ACCOUNT_RECOVERY_HISTORY_PATH_V1, { homeId, accountId, locator: ed25519Pk },
  ));
  if (!await verifyAccountRecoveryRotationBindingV1(proof, { homeId, accountId, ed25519Pk })) return null;
  const capsule = decodeBase64(historyCapsule, 'base64url');
  if (computeAccountRecoveryHistoryDigestV1(capsule) !== proof.binding.historyDigest) return null;
  const history = openAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator }, contentRoot: input.contentRoot, capsule });
  if (!history) return null;
  for (const root of history.predecessorContentRoots) root.fill(0);
  return { legacyContentKey: history.legacyContentKey, accountXWingPublicKey: proof.binding.xWingDraft11Pk };
}
