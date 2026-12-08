export const lapsePurchaseKey = (accountId: string) => `backup-vault.lapse-purchase.v1:${accountId}`;

export type BackupVaultLapsePurchase = Readonly<{ productId: string; subscriptionId?: string }>;

export function parseBackupVaultLapsePurchase(value: string | null | undefined): BackupVaultLapsePurchase | null {
    if (!value) return null;
    try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object' || !('productId' in parsed)
            || typeof parsed.productId !== 'string' || parsed.productId.length === 0) return null;
        if ('subscriptionId' in parsed && parsed.subscriptionId !== undefined
            && (typeof parsed.subscriptionId !== 'string' || parsed.subscriptionId.length === 0)) return null;
        return parsed as BackupVaultLapsePurchase;
    } catch { return null; }
}
