import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { rotateAccountRecoveryKeyAndSignIn } from '@happier-tests/ui-historical-account-recovery';
import { waitFor } from './timing';

/** Replaces an enrolled Account's recovery key through the app's own flow, then completes the Account reseal. */
export async function rotateTestAccountRecoveryKey(params: Parameters<typeof rotateAccountRecoveryKeyAndSignIn>[0]) {
  const rotated = await rotateAccountRecoveryKeyAndSignIn(params);
  const contentRoot = deriveAccountContentRootV2(rotated.secret);
  const headers = { authorization: `Bearer ${rotated.credentials.token}`, 'content-type': 'application/json' };
  const readCurrentness = async () => AccountEncryptionCurrentnessResponseSchema.parse(
    await (await fetch(new URL('/v1/account/encryption/currentness', params.serverUrl), { headers })).json());
  const reseal = await fetch(new URL('/v1/account/encryption/reseal/complete', params.serverUrl), { method: 'POST', headers, body: JSON.stringify({
    accountXWingPk: encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url'),
    expectedSettingsVersion: (await readCurrentness()).settingsVersion ?? 0, credentials: [],
  }) });
  if (!reseal.ok) throw new Error(`Account reseal completion refused (${reseal.status})`);
  await waitFor(async () => (await readCurrentness()).accountScopedResealComplete === true, { context: 'rotated Account reseal completion' });
  return { ...rotated, contentRoot };
}
