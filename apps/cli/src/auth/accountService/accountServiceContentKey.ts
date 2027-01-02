import type { AccountDirectoryMeResponseV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh/shellQuote';

import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

import type { CliAccountServiceRestrictedCredential } from './cliAccountServiceSession';

export function isAccountServiceContentKeyMissing(
  mode: AccountDirectoryMeResponseV1['encryptionMode'] | undefined,
  credential: Pick<CliAccountServiceRestrictedCredential, 'accountContentPrivateKey'>,
): boolean {
  return mode === 'e2ee' && !credential.accountContentPrivateKey;
}

export function formatAccountServiceUseCommand(endpoint: string): string {
  const address = /^[a-z0-9:/._%~-]+$/iu.test(endpoint) ? endpoint : safeBashSingleQuote(endpoint);
  return `${readCliToolName()} auth service use ${address}`;
}

export class AccountServiceContentKeyMissingError extends Error {
  static readonly code = 'account_service_content_key_missing';
  readonly code = AccountServiceContentKeyMissingError.code;
  readonly retryable = false;

  constructor(endpoint: string, keyLoginAvailable?: boolean) {
    const missing = "This computer can't open your Account's encrypted content yet";
    super(keyLoginAvailable === false
      ? `${missing}, and this Account Service doesn't accept recovery keys.`
      : `${missing}. To add your recovery key, run: ${formatAccountServiceUseCommand(endpoint)} --recovery-key`);
  }
}
