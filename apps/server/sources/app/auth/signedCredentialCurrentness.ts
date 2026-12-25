import { isActiveHomeAccountStatus, type AccountStatusV1 } from '@happier-dev/protocol/home/governance';

/** The Account a signed bearer is checked against: joined through its sign-in row, or read directly without `sid`. */
export type SignedCredentialAccountRecord = Readonly<{
  tokenEpoch: number;
  status: AccountStatusV1;
  legacySignInsRevoked?: boolean;
  encryptionMode?: string;
}>;

export type SignedCredentialRecordIdentity = Readonly<{
  tokenEpoch: number | undefined;
  signInId?: string;
  legacySignIn?: boolean;
  expectedAccountMode?: 'plain' | 'e2ee';
}>;

export function isSignedCredentialAccountCurrent(
  account: Readonly<{ tokenEpoch: number; status: AccountStatusV1 }> | null,
  tokenEpoch: number | undefined,
): boolean {
  return (
    account !== null &&
    tokenEpoch !== undefined &&
    isActiveHomeAccountStatus(account.status) &&
    account.tokenEpoch === tokenEpoch
  );
}

/**
 * The record rule of signed-bearer currentness, decided on rows the caller already read.
 * `account` is null when the bearer's sign-in row is gone or belongs to another Account.
 * `auth.isSignedCredentialCurrent` reads the rows and applies this rule; terminal-bound
 * credentials additionally need its Machine read.
 */
export function isSignedCredentialRecordCurrent(
  {
    tokenEpoch,
    expectedAccountMode,
    legacySignIn,
  }: SignedCredentialRecordIdentity,
  account: SignedCredentialAccountRecord | null,
): boolean {
  if (expectedAccountMode !== undefined && account?.encryptionMode !== expectedAccountMode) return false;
  if (!isSignedCredentialAccountCurrent(account, tokenEpoch)) return false;
  return !(legacySignIn && account?.legacySignInsRevoked === true);
}
