const storageKeyUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Account IDs admitted into local filenames and B2 object prefixes. */
export function isAccountIdForStorageKey(value: string): boolean {
  return /^c[a-z0-9]{20,31}$/.test(value) || storageKeyUuid.test(value);
}

/** Vault credential wire prefix. B2 callers append a slash at the object-key boundary. */
export function formatBackupVaultStoragePrefix(accountId: string, generation?: string): string {
  if (!isAccountIdForStorageKey(accountId)) throw new Error('invalid_backup_vault_account_id');
  return `accounts/${accountId}/vault${generation ? `-${generation}` : ''}`;
}

export function isBackupVaultStoragePrefixForAccount(prefix: string, accountId: string): boolean {
  if (!isAccountIdForStorageKey(accountId)) return false;
  const legacy = formatBackupVaultStoragePrefix(accountId);
  if (prefix === legacy) return true;
  if (!prefix.startsWith(`${legacy}-`)) return false;
  const generation = prefix.slice(legacy.length + 1);
  return storageKeyUuid.exec(generation)?.[0] === generation;
}
