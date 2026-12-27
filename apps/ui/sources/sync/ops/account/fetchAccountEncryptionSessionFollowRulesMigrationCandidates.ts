import type { ListSessionFollowRulesResponseV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';
import { readSessionFollowRuleCensus, type OpenedSessionFollowRule } from '@/sync/api/session/sessionFollowRulesApi';

export function fetchAccountEncryptionSessionFollowRulesMigrationCandidates(params: Readonly<{
    storage: AccountScopedStorageContext;
    inventory?: ListSessionFollowRulesResponseV1;
    request(path: string, init?: RequestInit): Promise<Response>;
    assertCurrent(): void;
}>): Promise<readonly OpenedSessionFollowRule[]> {
    const { storage, ...transport } = params;
    return readSessionFollowRuleCensus({ ...transport, ...storage });
}
