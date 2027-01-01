export const installationKeyRefusedMessage = (machine: string) => `If the computer was just updated, wait a minute and try again. Otherwise, update or restart Happier on ${machine}, then try again. If it still fails, open Happier on a device where you signed in with your recovery key, or pair the computer again. Nothing was sent to it.`;

export const COMPUTER_OWNER_ENCRYPTION_DISABLED_MESSAGE = "This computer's owner doesn't use encryption, so Happier can't make sure your encrypted content reaches only that computer. Ask them to turn on encryption, or choose another computer.";

export const PQ_ACCOUNT_FOREIGN_MACHINE = 'pq_account_foreign_machine' as const;
export const PQ_ACCOUNT_FOREIGN_MACHINE_MESSAGE = "This Machine belongs to another person and can't open this Account's encrypted data. Start on one of your own Machines.";
/** The App says the same through errors.machineKeyPending; CLI and agents read this text with the typed recipient_key_pending code. */
export const RECIPIENT_KEY_PENDING_MESSAGE = "Access is waiting for this Machine’s encryption key. The owner’s Happier can deliver it when they’re online.";
