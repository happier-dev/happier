import type { Encryption } from '@/sync/encryption/encryption';
import { resolveSessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import type { ResolvedServerAccountRequestContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerAccountRequestContext';

/** Carry the by-ID owner's captured reader to readiness checks and coalesced borrowers. */
export function createSessionRouteReader(initial: Readonly<{
    sessionId: string;
    accountId: string;
    serverId: string | null | undefined;
    encryption: Encryption | null;
}>) {
    let accountId = initial.accountId;
    let serverId = initial.serverId;
    let encryption = initial.encryption;
    const readEncryption = () => resolveSessionContentReader(encryption, serverId);
    return {
        get accountId() { return accountId; },
        get encryption() { return readEncryption(); },
        capture(context: ResolvedServerAccountRequestContext): void {
            if (context.scope === 'scoped') {
                accountId = context.targetAccountId;
                serverId = context.targetServerId;
                encryption = context.encryption;
            }
        },
        readSessionEncryption: () => readEncryption()?.getSessionEncryption(initial.sessionId) ?? null,
    };
}
