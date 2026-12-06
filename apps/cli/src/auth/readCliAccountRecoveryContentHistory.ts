import {
  ACCOUNT_RECOVERY_HISTORY_PATH_V1, AccountRecoveryHistoryReadResponseV1Schema,
  readVerifiedAccountRecoveryHistoryCapsuleV1,
  type AccountRecoveryHistoryReadRequestV1,
} from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { openAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

export async function readCliAccountRecoveryContentHistory(input: Readonly<{
  homeId: string;
  accountId: string;
  locator: Uint8Array;
  contentRoot: Uint8Array;
  read: (path: string, body: AccountRecoveryHistoryReadRequestV1) => Promise<unknown>;
}>): Promise<Readonly<{ legacyContentKey: Uint8Array; accountXWingPublicKey: string }> | null> {
  const { homeId, accountId, locator } = input;
  const ed25519Pk = encodeBase64(locator, 'base64url');
  const response = AccountRecoveryHistoryReadResponseV1Schema.parse(await input.read(
    ACCOUNT_RECOVERY_HISTORY_PATH_V1, { homeId, accountId, locator: ed25519Pk },
  ));
  const verified = await readVerifiedAccountRecoveryHistoryCapsuleV1(response, { homeId, accountId, locator });
  if (!verified) return null;
  const history = openAccountRecoveryHistoryV1({ scope: verified.scope, contentRoot: input.contentRoot, capsule: verified.capsule });
  if (!history) return null;
  for (const root of history.predecessorContentRoots) root.fill(0);
  return { legacyContentKey: history.legacyContentKey, accountXWingPublicKey: response.binding.xWingDraft11Pk };
}
