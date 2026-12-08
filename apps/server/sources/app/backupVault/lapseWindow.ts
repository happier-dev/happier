const DAY_MS = 86_400_000;

export const BACKUP_VAULT_GRACE_MS = 30 * DAY_MS;
export const BACKUP_VAULT_WARNING_LEAD_MS = 7 * DAY_MS;
export const BACKUP_VAULT_WARNING_MS = BACKUP_VAULT_GRACE_MS - BACKUP_VAULT_WARNING_LEAD_MS;

export const backupVaultLapseKeyPrefix = 'backup-vault.lapsed-at.v1:';
export const backupVaultLapseKey = (accountId: string) => `${backupVaultLapseKeyPrefix}${accountId}`;
