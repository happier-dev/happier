import type { ProviderDeletionNoticeV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';

/** Leave the last quarter of native stopped retention for retries. The signed deletion date stays fixed. */
export function resolveHostedStoppedStorageRenewalAt(notices: readonly ProviderDeletionNoticeV1[] | undefined,
    stoppedAt: number, deleteAt: number): number | undefined {
    const keptMs = Math.min(...(notices ?? []).flatMap(({ kind, rule }) =>
        kind === 'stopped-storage' && rule?.kind === 'after-stop' ? [rule.afterMs] : []));
    return stoppedAt + keptMs < deleteAt ? stoppedAt + keptMs * 3 / 4 : undefined;
}
