import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';

/** Show a new Account's key to the person, once. The words are the same wherever the terminal makes one. */
export function presentNewRecoveryKey(secret: Uint8Array, write: (line: string) => void = console.log): void {
  write(`Account recovery key: ${formatRecoveryKey(secret)}`);
  write('Store this recovery key somewhere safe. It is required to recover this Account.');
}
