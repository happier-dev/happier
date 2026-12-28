import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import {
  openAccountScopedBlobCiphertext, sealAccountEncryptionOffBlobCiphertext, sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';

const KIND = 'account_encryption_off';

const AccountEncryptionOffStatementV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  accountId: z.string().check(z.minLength(1)),
  homeId: z.string().check(z.minLength(1)),
  offAtMs: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
}));
export type AccountEncryptionOffStatementV1 = z.infer<typeof AccountEncryptionOffStatementV1Schema>;

/** The person's decision to use this Account without encryption, sealed with the Account's keys. */
export function sealAccountEncryptionOffStatementV1(params: Readonly<{
  accountId: string;
  homeId: string;
  offAtMs: number;
  material: AccountScopedContentCryptoMaterial;
  /** The source policy when turning encryption off; omitted when confirming an already Plain Account. */
  writePolicy?: AdmittedAccountWritePolicy;
  randomBytes: (length: number) => Uint8Array;
}>): string {
  const { accountId, homeId, offAtMs, material, writePolicy, randomBytes } = params;
  const payload = AccountEncryptionOffStatementV1Schema.parse({ v: 1, accountId, homeId, offAtMs });
  const input = { material, randomBytes, payload };
  return writePolicy ? sealAccountScopedBlobCiphertext({ ...input, kind: KIND, writePolicy }) : sealAccountEncryptionOffBlobCiphertext(input);
}

/** When the person accepted using this Account without encryption, if these keys sealed it for this Account and Home. */
export function readAccountEncryptionOffAtMsV1(params: Readonly<{
  ciphertext: string;
  accountId: string;
  homeId: string;
  material: AccountScopedContentCryptoMaterial;
}>): number | null {
  let opened: Readonly<{ value: unknown }> | null;
  try {
    opened = openAccountScopedBlobCiphertext({ kind: KIND, material: params.material, ciphertext: params.ciphertext });
  } catch {
    // A sign-in without the current Account key can't open it.
    return null;
  }
  const statement = AccountEncryptionOffStatementV1Schema.safeParse(opened?.value);
  return statement.success && statement.data.accountId === params.accountId && statement.data.homeId === params.homeId
    ? statement.data.offAtMs : null;
}
