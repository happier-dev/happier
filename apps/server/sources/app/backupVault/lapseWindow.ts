const DAY_MS = 86_400_000;

export const BACKUP_VAULT_GRACE_MS = 30 * DAY_MS;
const BACKUP_VAULT_WARNING_LEAD_MS = 7 * DAY_MS;
export const BACKUP_VAULT_WARNING_MS = BACKUP_VAULT_GRACE_MS - BACKUP_VAULT_WARNING_LEAD_MS;

export function backupVaultReadAccessDeadline(lapsedAt: number): number {
    return lapsedAt + BACKUP_VAULT_GRACE_MS;
}

export function backupVaultDeletionDeadline(lapsedAt: number, warningAt: number): number {
    return Math.max(backupVaultReadAccessDeadline(lapsedAt), warningAt + BACKUP_VAULT_WARNING_LEAD_MS);
}

export const backupVaultLapseKeyNamespace = 'backup-vault.lapsed-at.v';
export const backupVaultLapseKeyPrefix = `${backupVaultLapseKeyNamespace}1:`;
export const backupVaultLapseKey = (accountId: string) => `${backupVaultLapseKeyPrefix}${accountId}`;
