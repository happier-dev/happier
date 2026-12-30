import type { ArtifactHeader, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { artifactContentUnavailable, type LazyActionAccountContext } from './actionAccountContext';

/** The mounted private notice mutations use one fresh, mode-checked Artifact as their CAS basis. */
export function createMountedAccountNoticePort(account: LazyActionAccountContext, scope: Readonly<{
    accountId: string;
    serverId?: string;
    signal?: AbortSignal;
}>) {
    const assertCurrent = () => {
        scope.signal?.throwIfAborted();
        account.assertCurrent();
        if (account.accountId !== scope.accountId || scope.serverId
            && !areServerProfileIdentifiersEquivalent(account.serverId, scope.serverId)) {
            throw Object.assign(new Error('action_account_scope_changed'), { code: 'action_account_scope_changed' });
        }
    };
    let basis: DecryptedArtifact | null = null;
    return {
        accountId: scope.accountId,
        assertCurrent,
        async read(artifactId: string) {
            assertCurrent();
            basis = await account.readArtifact(artifactId, { fresh: true, signal: scope.signal });
            assertCurrent();
            if (!basis?.isDecrypted || basis.draft === true || basis.bodyVersion === undefined) return null;
            const header = basis.rawHeader ?? basis.header;
            if (!header) return null;
            return { ...basis, artifactId: basis.id, header, body: basis.body,
                revision: { headerVersion: basis.headerVersion, bodyVersion: basis.bodyVersion } };
        },
        async write(request: Readonly<{ artifactId: string; header: ArtifactHeader; body: string; retry?: 'none' }>) {
            assertCurrent();
            if (!basis) throw new Error('usage_notice_unavailable');
            const committed = await account.updateArtifact(request.artifactId, request.header, request.body, basis, assertCurrent,
                { retry: request.retry });
            if (!committed || committed.bodyVersion === undefined) throw artifactContentUnavailable(committed);
            return { ok: true as const, revision: { headerVersion: committed.headerVersion, bodyVersion: committed.bodyVersion } };
        },
    };
}
